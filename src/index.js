// iGPSPORT Sync V9 - DROPBOX OAUTH READ ONLY - Cloudflare Worker - SOLA LETTURA
// Conserva gli endpoint Intervals.icu e iGPSPORT gia' funzionanti.
const INTERVALS_API = "https://intervals.icu/api/v1";
const IGPSPORT_API = "https://prod.eu.igpsport.com/service/";

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
function apiError(message, status = 502, details = {}) {
  return jsonResponse({ success: false, error: message, ...details }, status);
}
function formatDate(date) { return date.toISOString().slice(0, 10); }
function dateRange(days, future = false) {
  const today = new Date();
  const other = new Date(today);
  other.setUTCDate(other.getUTCDate() + (future ? days : -days));
  return future
    ? { oldest: formatDate(today), newest: formatDate(other) }
    : { oldest: formatDate(other), newest: formatDate(today) };
}
function getNumber(url, name, fallback, maximum) {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, maximum) : fallback;
}

// INTERVALS.ICU: nessuna modifica alle operazioni di scrittura (non presenti).
async function intervalsRequest(path, env) {
  if (!env.INTERVALS_API_KEY) return apiError("INTERVALS_API_KEY mancante", 503);
  try {
    const response = await fetch(INTERVALS_API + path, {
      method: "GET",
      headers: {
        Authorization: "Basic " + btoa("API_KEY:" + env.INTERVALS_API_KEY),
        Accept: "application/json"
      },
      redirect: "manual",
      signal: AbortSignal.timeout(20000)
    });
    if (response.status === 401) return apiError("API Key Intervals.icu non valida", 502, { httpStatus: 401 });
    if (!response.ok) return apiError("Errore API Intervals.icu", 502, { httpStatus: response.status });
    return jsonResponse(await response.json());
  } catch (error) {
    console.error("Intervals error:", error.name);
    return apiError("Connessione a Intervals.icu non riuscita");
  }
}
async function getIntervalsActivities(url, env) {
  const dates = dateRange(getNumber(url, "days", 30, 365));
  return intervalsRequest(`/athlete/0/activities?oldest=${dates.oldest}&newest=${dates.newest}`, env);
}
async function getIntervalsPlanned(url, env) {
  const dates = dateRange(getNumber(url, "days", 7, 90), true);
  const response = await intervalsRequest(`/athlete/0/events?oldest=${dates.oldest}&newest=${dates.newest}`, env);
  if (!response.ok) return response;
  const events = await response.json();
  if (!Array.isArray(events)) return apiError("Formato calendario Intervals.icu non valido");
  return jsonResponse(events.filter(event => event.category === "WORKOUT"));
}

// IGPSPORT: mantiene il login internazionale verificato dall'utente.
async function igpsportLogin(env) {
  if (!env.IGPSPORT_USERNAME || !env.IGPSPORT_PASSWORD) {
    throw new Error("Credenziali iGPSPORT mancanti nei Secrets");
  }
  const response = await fetch(IGPSPORT_API + "auth/account/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      appId: "igpsport-web",
      username: env.IGPSPORT_USERNAME,
      password: env.IGPSPORT_PASSWORD
    }),
    redirect: "manual",
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error("iGPSPORT login HTTP " + response.status);
  const result = await response.json();
  const token = result?.data?.access_token ?? result?.data?.accessToken ?? result?.access_token;
  if (!token) throw new Error("iGPSPORT non ha restituito un access token");
  return token;
}
function extractActivities(result) {
  const data = result?.data;
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") throw new Error("Formato risposta iGPSPORT non riconosciuto");
  const candidates = [data.records, data.list, data.rows, data.activities,
    data.activityList, data.page?.records, data.page?.list];
  for (const candidate of candidates) if (Array.isArray(candidate)) return candidate;
  throw new Error("Elenco attivita' iGPSPORT non trovato");
}
function firstValue(object, keys) {
  for (const key of keys) {
    const value = object?.[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
}
function numericValue(object, keys) {
  const value = firstValue(object, keys);
  if (value === null || typeof value === "boolean" || typeof value === "object") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function textValue(object, keys, fallback = null) {
  const value = firstValue(object, keys);
  return value !== null && (typeof value === "string" || typeof value === "number")
    ? String(value) : fallback;
}
function round(n, digits = 2) {
  if (n === null) return null;
  const factor = 10 ** digits;
  return Math.round((n + Number.EPSILON) * factor) / factor;
}
function normalizeActivity(a) {
  // Dati verificati nell'elenco iGPSPORT dell'utente:
  // rideDistance: metri; avgSpeed: metri/secondo (conversioni coerenti con i valori).
  // totalMovingTime e recordTime: restituiti grezzi fino a verifica delle unita'.
  const distanceMeters = numericValue(a, ["rideDistance", "distance", "totalDistance"]);
  const averageSpeedMS = numericValue(a, ["avgSpeed", "averageSpeed"]);
  const movingTimeRaw = numericValue(a, ["totalMovingTime", "movingTime", "moveTime"]);
  const durationRaw = numericValue(a, ["duration", "totalTime", "rideDuration", "sportTime", "elapsedTime"]);
  return {
    id: firstValue(a, ["rideId", "ride_id", "activityId", "id"]),
    nome: textValue(a, ["title", "name", "rideName", "activityName", "sportName"], "Allenamento"),
    tipo: textValue(a, ["sportType", "activityType", "type"], "Ride"),
    codiceAttivita: numericValue(a, ["exerciseType"]),
    data: firstValue(a, ["startTime", "startDate", "rideTime", "start_time", "sportDate", "date"]),
    distanza: distanceMeters === null ? null : round(distanceMeters / 1000, 2), // km
    distanzaKm: distanceMeters === null ? null : round(distanceMeters / 1000, 2),
    durata: durationRaw, // unita' non verificata
    tempoMovimento: movingTimeRaw, // unita' non verificata
    recordTimeOriginale: numericValue(a, ["recordTime"]), // significato da verificare
    velocitaMedia: averageSpeedMS === null ? null : round(averageSpeedMS * 3.6, 2), // km/h
    velocitaMassima: numericValue(a, ["maxSpeed", "maximumSpeed", "speedMax"]), // unita' non verificata
    dislivelloPositivo: numericValue(a, ["totalAscent", "ascent", "elevationGain", "climb", "totalClimb"]),
    dislivelloNegativo: numericValue(a, ["totalDescent", "descent", "elevationLoss"]),
    altitudineMassima: numericValue(a, ["maxAltitude", "maximumAltitude", "maxElevation"]),
    altitudineMinima: numericValue(a, ["minAltitude", "minimumAltitude", "minElevation"]),
    frequenzaCardiacaMedia: numericValue(a, ["avgHeartRate", "averageHeartRate", "avgHr", "averageHr"]),
    frequenzaCardiacaMassima: numericValue(a, ["maxHeartRate", "maximumHeartRate", "maxHr"]),
    potenzaMedia: numericValue(a, ["avgPower", "averagePower", "powerAvg"]),
    potenzaMassima: numericValue(a, ["maxPower", "maximumPower", "powerMax"]),
    potenzaNormalizzata: numericValue(a, ["normalizedPower", "normalPower", "np"]),
    cadenzaMedia: numericValue(a, ["avgCadence", "averageCadence", "avgRpm"]),
    cadenzaMassima: numericValue(a, ["maxCadence", "maximumCadence", "maxRpm"]),
    calorie: numericValue(a, ["calories", "calorie", "totalCalories", "kcal"]),
    temperaturaMedia: numericValue(a, ["avgTemperature", "averageTemperature", "avgTemp"]),
    temperaturaMassima: numericValue(a, ["maxTemperature", "maxTemp"]),
    trainingStress: numericValue(a, ["tss", "trainingStressScore"]),
    intensityFactor: numericValue(a, ["if", "intensityFactor"]),
    dispositivo: textValue(a, ["productName", "deviceName", "deviceModel", "deviceType"]),
    prodottoCodice: numericValue(a, ["product"]),
    fitDisponibile: Boolean(firstValue(a, ["fitUrl", "fitFileUrl", "fileUrl", "fitFileId"])),
    // false significa solo che nell'ELENCO non c'e' un riferimento FIT.
    unita: {
      distanza: "km", velocitaMedia: "km/h", dislivelloPositivo: "m",
      durata: "da_verificare", tempoMovimento: "da_verificare",
      recordTimeOriginale: "da_verificare", velocitaMassima: "da_verificare"
    }
  };
}
async function fetchIGPSPORTActivities(limit, env) {
  const token = await igpsportLogin(env);
  const allActivities = [];
  const pageSize = 20;
  for (let page = 1; page <= Math.ceil(limit / pageSize); page++) {
    const params = new URLSearchParams({
      pageNo: String(page), pageSize: String(pageSize), sort: "1", reqType: "0"
    });
    const endpoint = IGPSPORT_API + "web-gateway/web-analyze/activity/queryMyActivity?" + params;
    const response = await fetch(endpoint, {
      method: "GET",
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error("iGPSPORT attivita' HTTP " + response.status);
    const activities = extractActivities(await response.json());
    allActivities.push(...activities);
    if (activities.length < pageSize) break;
  }
  const unique = new Map();
  for (const activity of allActivities) {
    const id = firstValue(activity, ["rideId", "ride_id", "activityId", "id"]);
    if (id !== null) unique.set(String(id), activity);
  }
  return Array.from(unique.values()).slice(0, limit);
}
async function getIGPSPORTActivities(url, env) {
  try {
    const limit = getNumber(url, "limit", 20, 1000);
    const activities = (await fetchIGPSPORTActivities(limit, env)).map(normalizeActivity);
    return jsonResponse({ success: true, source: "iGPSPORT", version: "9.2", total: activities.length, activities });
  } catch (error) {
    console.error("iGPSPORT error:", error.name, error.message);
    return apiError("Lettura iGPSPORT non riuscita", 502, { tipo: error.name, dettaglio: "Controlla i log Cloudflare" });
  }
}
async function getIGPSPORTFields(env) {
  try {
    const activities = await fetchIGPSPORTActivities(1, env);
    if (!activities.length) return jsonResponse({ success: true, fields: [] });
    const fields = Object.keys(activities[0]).sort().map(key => {
      const value = activities[0][key];
      return {
        campo: key,
        tipo: value === null ? "null" : Array.isArray(value) ? "array" : typeof value,
        valorizzato: value !== null && value !== undefined && value !== ""
      };
    });
    return jsonResponse({ success: true, source: "iGPSPORT", version: "9.2", diagnostic: "nomi_campi", fields });
  } catch (error) {
    console.error("iGPSPORT fields error:", error.name, error.message);
    return apiError("Diagnostica iGPSPORT non riuscita");
  }
}

// TEST SICURO: verifica soltanto il riferimento al FIT dell'attivita' del 27/12/2026.
// Non restituisce il link firmato, il token, il file o dati personali.
async function checkIGPSPORTFit(env) {
  const rideId = 300049279;
  try {
    const token = await igpsportLogin(env);
    const response = await fetch(
      IGPSPORT_API + "web-gateway/web-analyze/activity/getDownloadUrl/" + rideId,
      {
        method: "GET",
        headers: { Authorization: "Bearer " + token, Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(20000)
      }
    );
    if (!response.ok) {
      return jsonResponse({
        success: false, source: "iGPSPORT", rideId,
        fase: "getDownloadUrl", httpStatus: response.status,
        message: "Il server non ha restituito un riferimento FIT valido"
      }, 502);
    }
    const result = await response.json();
    const data = result?.data;
    // Il formato esatto della risposta europea non e' ancora verificato.
    const candidate = typeof data === "string" ? data :
      (data?.url ?? data?.downloadUrl ?? data?.fitUrl ?? null);
    let validLink = false;
    if (typeof candidate === "string") {
      try {
        const parsed = new URL(candidate);
        validLink = parsed.protocol === "https:";
      } catch (_) { validLink = false; }
    }
    return jsonResponse({
      success: validLink,
      source: "iGPSPORT",
      version: "9.2",
      rideId,
      fase: "getDownloadUrl",
      apiCode: typeof result?.code === "number" ? result.code : null,
      riferimentoFitDisponibile: validLink,
      formatoData: Array.isArray(data) ? "array" : (data === null ? "null" : typeof data),
      campiData: data && typeof data === "object" && !Array.isArray(data)
        ? Object.keys(data).filter(key => !/token|secret|password|auth|cookie/i.test(key)).slice(0, 20)
        : [],
      message: validLink
        ? "Riferimento FIT individuato. Nessun file scaricato o caricato."
        : "Riferimento FIT non riconosciuto: verificare la struttura della risposta."
    });
  } catch (error) {
    console.error("iGPSPORT FIT check error:", error.name, error.message);
    return apiError("Test FIT iGPSPORT non riuscito", 502, { tipo: error.name });
  }
}



// Estrae il timestamp di partenza dai messaggi FIT session (global 18, campo 2).
// Se manca, usa il primo timestamp record (global 20, campo 253).
// I timestamp FIT sono secondi dal 31/12/1989 00:00 UTC.
function getFitStartTime(bytes) {
  const headerSize = bytes[0];
  const dataSize = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true);
  const end = headerSize + dataSize;
  const definitions = new Array(16);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = headerSize;
  let sessionStart = null;
  let firstRecord = null;
  while (pos < end) {
    const head = bytes[pos++];
    if (head & 0x80) {
      const local = (head >> 5) & 3;
      const def = definitions[local];
      if (!def) return null;
      const parsed = readFitMessage(def, bytes, view, pos, end);
      if (!parsed) return null;
      pos = parsed.next;
      if (def.global === 18 && parsed.values[2] != null) {
        const n = parsed.values[2];
        if (sessionStart === null || n < sessionStart) sessionStart = n;
      }
      if (def.global === 20 && firstRecord === null && parsed.values[253] != null) {
        firstRecord = parsed.values[253];
      }
      continue;
    }
    const local = head & 15;
    if (head & 0x40) {
      if (pos + 5 > end) return null;
      const architecture = bytes[pos + 1];
      const little = architecture === 0;
      const global = view.getUint16(pos + 2, little);
      const fieldCount = bytes[pos + 4];
      pos += 5;
      if (pos + fieldCount * 3 > end) return null;
      const fields = [];
      for (let i = 0; i < fieldCount; i++) {
        fields.push({ number: bytes[pos], size: bytes[pos + 1], base: bytes[pos + 2] });
        pos += 3;
      }
      if (head & 0x20) {
        if (pos + 1 > end) return null;
        const devCount = bytes[pos++];
        if (pos + devCount * 3 > end) return null;
        for (let i = 0; i < devCount; i++) {
          fields.push({ number: -1, size: bytes[pos + 1], base: 0 });
          pos += 3;
        }
      }
      definitions[local] = { global, little, fields };
    } else {
      const def = definitions[local];
      if (!def) return null;
      const parsed = readFitMessage(def, bytes, view, pos, end);
      if (!parsed) return null;
      pos = parsed.next;
      if (def.global === 18 && parsed.values[2] != null) {
        const n = parsed.values[2];
        if (sessionStart === null || n < sessionStart) sessionStart = n;
      }
      if (def.global === 20 && firstRecord === null && parsed.values[253] != null) {
        firstRecord = parsed.values[253];
      }
    }
  }
  const seconds = sessionStart ?? firstRecord;
  if (seconds == null || seconds === 0xffffffff || seconds < 0) return null;
  const date = new Date((631065600 + seconds) * 1000);
  return Number.isNaN(date.getTime()) ? null : date;
}
function readFitMessage(def, bytes, view, pos, end) {
  const values = {};
  for (const field of def.fields) {
    if (pos + field.size > end) return null;
    if ((field.number === 2 && def.global === 18 ||
         field.number === 253 && def.global === 20) &&
        field.size === 4 && (field.base & 31) === 6) {
      values[field.number] = view.getUint32(pos, def.little);
    }
    pos += field.size;
  }
  return { next: pos, values };
}
function makeFitFilename(date) {
  // L'ora locale italiana viene calcolata con la zona Europe/Rome (anche ora legale).
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `ride-0-${values.year}-${values.month}-${values.day}-${values.hour}-${values.minute}-${values.second}.fit`;
}

// Download FIT per ID specificato, predefinito 300049279.
// Il link firmato resta sul server. Nessun upload o salvataggio permanente.
const DEFAULT_RIDE_ID = 300049279;
const MAX_FIT_BYTES = 25 * 1024 * 1024;

function isAllowedFitHost(hostname) {
  const host = hostname.toLowerCase();
  // Consentiti solo domini del fornitore o di noti storage cloud.
  // Se il link reale usa un altro dominio, NON allargare senza verificarlo.
  const suffixes = [
    "igpsport.com", "aliyuncs.com", "amazonaws.com", "cloudfront.net",
    "myqcloud.com", "blob.core.windows.net"
  ];
  return suffixes.some(suffix => host === suffix || host.endsWith("." + suffix));
}

async function downloadTestFIT(env, url) {
  const idRaw = url.searchParams.get("id") ?? String(DEFAULT_RIDE_ID);
  if (!/^[1-9][0-9]{0,14}$/.test(idRaw)) return apiError("ID attività non valido", 400);
  const rideId = idRaw;
  try {
    const token = await igpsportLogin(env);
    const urlResponse = await fetch(
      IGPSPORT_API + "web-gateway/web-analyze/activity/getDownloadUrl/" + rideId,
      {
        method: "GET",
        headers: { Authorization: "Bearer " + token, Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(20000)
      }
    );
    if (!urlResponse.ok) {
      return apiError("iGPSPORT non ha fornito il link FIT", 502, { httpStatus: urlResponse.status });
    }
    const payload = await urlResponse.json();
    if (payload?.code !== undefined && payload.code !== 0) {
      return apiError("iGPSPORT ha rifiutato la richiesta FIT", 502, { apiCode: payload.code });
    }
    const data = payload?.data;
    const signedUrl = typeof data === "string" ? data :
      (data?.url ?? data?.downloadUrl ?? data?.fitUrl ?? null);
    if (typeof signedUrl !== "string") {
      return apiError("Link FIT assente o formato non riconosciuto");
    }
    let parsed;
    try { parsed = new URL(signedUrl); } catch (_) {
      return apiError("Link FIT non valido");
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password ||
        parsed.port || !isAllowedFitHost(parsed.hostname)) {
      return apiError("Dominio del file FIT non ancora autorizzato", 502, {
        // Solo hostname, mai URL completo o query firmata.
        host: parsed.hostname
      });
    }
    const fileResponse = await fetch(parsed.toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(30000)
      // Non inoltriamo token o credenziali a un host di storage.
    });
    if (!fileResponse.ok) {
      return apiError("Download FIT non riuscito", 502, { httpStatus: fileResponse.status });
    }
    const lengthHeader = Number(fileResponse.headers.get("content-length"));
    if (Number.isFinite(lengthHeader) && lengthHeader > MAX_FIT_BYTES) {
      return apiError("FIT troppo grande (limite 25 MB)", 413);
    }
    if (!fileResponse.body) return apiError("Risposta FIT vuota");
    const reader = fileResponse.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FIT_BYTES) {
        await reader.cancel();
        return apiError("FIT troppo grande (limite 25 MB)", 413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (total < 14) return apiError("File troppo piccolo per essere un FIT");
    const headerSize = bytes[0];
    const fitSignature = String.fromCharCode(...bytes.subarray(8, 12));
    if ((headerSize !== 12 && headerSize !== 14) || fitSignature !== ".FIT") {
      return apiError("Il download non contiene un file FIT valido");
    }
    const dataSize = new DataView(bytes.buffer).getUint32(4, true);
    if (headerSize + dataSize + 2 !== total) {
      return apiError("Dimensione FIT incoerente: file incompleto o alterato");
    }
    const startTime = getFitStartTime(bytes);
    if (!startTime) return apiError("Data e ora di partenza non trovate nel FIT: nessun nome inventato");
    const filename = makeFitFilename(startTime);
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.ant.fit",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(total),
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch (error) {
    console.error("iGPSPORT FIT download error:", error.name);
    return apiError("Download FIT non riuscito", 502, { tipo: error.name });
  }
}


// ======================================================
// V6: CONFRONTO IGPSPORT / INTERVALS.ICU (SOLA LETTURA)
// Non assume che due attivita' nella stessa data siano identiche.
// Gli stati sono indicativi: non autorizzano upload automatici.
// ======================================================
function isoDay(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4})[.\/-](\d{2})[.\/-](\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}
function finiteNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function intervalsStartDay(a) {
  // start_date_local e' preferibile per evitare cambi di giorno UTC.
  return isoDay(a.start_date_local ?? a.start_date ?? a.start_date_time ?? a.date ?? "");
}
function intervalsDistanceKm(a) {
  const metres = finiteNumber(a.distance);
  return metres === null ? null : metres / 1000;
}
function intervalsMovingSeconds(a) {
  return finiteNumber(a.moving_time ?? a.movingTime ?? a.elapsed_time);
}
function isNear(a, b, absoluteTolerance, relativeTolerance) {
  return a !== null && b !== null &&
    Math.abs(a - b) <= Math.max(absoluteTolerance, Math.max(Math.abs(a), Math.abs(b)) * relativeTolerance);
}
function sourceInfo(a) {
  // Alcuni campi potrebbero non essere presenti nella risposta breve Intervals.
  // Non deduciamo mai l'origine dal solo nome dell'attivita'.
  const keys = ["source", "source_type", "sourceType", "icu_source", "provider",
    "integration", "external_id", "externalId", "filename", "file_name",
    "device_name", "deviceName"];
  const metadata = {};
  for (const key of keys) {
    const value = a[key];
    if (typeof value === "string" && value.length <= 250) metadata[key] = value;
  }
  const sourceText = [metadata.source, metadata.source_type, metadata.sourceType,
    metadata.icu_source, metadata.provider, metadata.integration].filter(Boolean).join(" ").toLowerCase();
  let origine = "sconosciuta";
  if (/strava/.test(sourceText)) origine = "strava";
  else if (/igpsport/.test(sourceText)) origine = "igpsport";
  else if (sourceText) origine = "altra";
  return { origine, metadata };
}
function fitFilenameFromExternalId(a) {
  const external = a.external_id ?? a.externalId;
  if (typeof external !== "string") return null;
  const filename = external.split(/[\\/]/).pop();
  return /^ride-0-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.fit$/i.test(filename)
    ? filename.toLowerCase() : null;
}
function compareOne(igp, intervals, originalFilename = null, fitError = null) {
  const day = isoDay(igp.data);
  const d = finiteNumber(igp.distanzaKm);
  const seconds = finiteNumber(igp.tempoMovimento);
  const exact = originalFilename ? intervals.find(a =>
    String(a.external_id ?? a.externalId ?? "").toLowerCase() === originalFilename.toLowerCase()
  ) : null;
  const candidates = intervals.filter(a =>
    intervalsStartDay(a) === day &&
    (isNear(d, intervalsDistanceKm(a), 0.5, 0.03) ||
     (isNear(seconds, intervalsMovingSeconds(a), 180, 0.08) &&
      isNear(d, intervalsDistanceKm(a), 1, 0.05)))
  );
  const candidate = exact ?? candidates[0] ?? null;
  const source = candidate ? sourceInfo(candidate) : null;
  let confronto, motivazione;
  if (exact) {
    confronto = "fit_originale_presente";
    motivazione = "external_id identico al nome FIT letto dal file iGPSPORT";
  } else if (fitError) {
    confronto = "verifica_fit_non_riuscita";
    motivazione = "Impossibile ricavare il nome FIT originale: confronto non conclusivo";
  } else if (!originalFilename) {
    confronto = "verifica_fit_non_eseguita";
    motivazione = "Nome FIT originale non disponibile";
  } else if (candidates.some(a => sourceInfo(a).origine === "strava")) {
    confronto = "presente_strava";
    motivazione = "Attivita' simile da Strava, ma external_id FIT iGPSPORT non trovato";
  } else if (candidates.length) {
    confronto = "presente_altro_file";
    motivazione = "Attivita' simile presente ma external_id FIT originale differente o assente";
  } else {
    confronto = "fit_non_trovato";
    motivazione = "Nome FIT originale non trovato negli external_id consultati";
  }
  return {
    ...igp,
    nomeFitOriginale: originalFilename,
    confronto,
    intervalsId: candidate?.id ?? null,
    origineIntervals: source?.origine ?? null,
    sorgenteDichiarata: source?.metadata ?? null,
    fitIGPSPORTConfermato: Boolean(exact),
    motivazione
  };
}

// Recupera il FIT solo per calcolarne il nome originale, senza salvarlo.
// Fallisce in modo conservativo se il server non risponde o il file non e' valido.
async function getOriginalFitFilename(rideId, token) {
  const urlResponse = await fetch(
    IGPSPORT_API + "web-gateway/web-analyze/activity/getDownloadUrl/" + encodeURIComponent(String(rideId)),
    { headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      redirect: "manual", signal: AbortSignal.timeout(15000) }
  );
  if (!urlResponse.ok) throw new Error("getDownloadUrl HTTP " + urlResponse.status);
  const payload = await urlResponse.json();
  if (payload?.code !== undefined && payload.code !== 0) throw new Error("getDownloadUrl API error");
  const data = payload?.data;
  const signed = typeof data === "string" ? data : data?.url ?? data?.downloadUrl ?? data?.fitUrl;
  if (typeof signed !== "string") throw new Error("FIT URL mancante");
  const target = new URL(signed);
  if (target.protocol !== "https:" || target.username || target.password || target.port ||
      !isAllowedFitHost(target.hostname)) throw new Error("FIT host non autorizzato");
  const fileResponse = await fetch(target.toString(), {
    method: "GET", redirect: "manual", signal: AbortSignal.timeout(25000)
  });
  if (!fileResponse.ok || !fileResponse.body) throw new Error("FIT download HTTP " + fileResponse.status);
  const declared = Number(fileResponse.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_FIT_BYTES) throw new Error("FIT troppo grande");
  const reader = fileResponse.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FIT_BYTES) { await reader.cancel(); throw new Error("FIT troppo grande"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  if (total < 14 || (bytes[0] !== 12 && bytes[0] !== 14) ||
      String.fromCharCode(...bytes.subarray(8, 12)) !== ".FIT") throw new Error("Non e' un FIT");
  const size = new DataView(bytes.buffer).getUint32(4, true);
  if (bytes[0] + size + 2 !== total) throw new Error("FIT incompleto");
  const date = getFitStartTime(bytes);
  if (!date) throw new Error("Ora di partenza FIT non disponibile");
  return makeFitFilename(date);
}
async function getIGPSPORTComparison(url, env) {
  if (!env.INTERVALS_API_KEY) return apiError("INTERVALS_API_KEY mancante", 503);
  const limit = getNumber(url, "limit", 5, 10);
  const offsetRaw = Number(url.searchParams.get("offset") ?? "0");
  if (!Number.isInteger(offsetRaw) || offsetRaw < 0 || offsetRaw > 95 || offsetRaw + limit > 100) {
    return apiError("Offset/limit non validi (massimo 100)", 400);
  }
  try {
    const raw = await fetchIGPSPORTActivities(offsetRaw + limit, env);
    const igpsport = raw.slice(offsetRaw, offsetRaw + limit).map(normalizeActivity);
    if (!igpsport.length) return jsonResponse({ success: true, version: "9.2", total: 0, activities: [] });
    const days = igpsport.map(a => isoDay(a.data)).filter(Boolean).sort();
    if (!days.length) return apiError("Date iGPSPORT non riconosciute");
    const oldest = new Date(days[0] + "T00:00:00Z");
    oldest.setUTCDate(oldest.getUTCDate() - 1);
    const newest = new Date(days[days.length - 1] + "T00:00:00Z");
    newest.setUTCDate(newest.getUTCDate() + 1);
    const path = `/athlete/0/activities?oldest=${formatDate(oldest)}&newest=${formatDate(newest)}`;
    const result = await intervalsRequest(path, env);
    if (!result.ok) return result;
    const intervals = await result.json();
    if (!Array.isArray(intervals)) return apiError("Formato attività Intervals.icu non valido");
    const token = await igpsportLogin(env);
    const activities = [];
    for (const a of igpsport) {
      let originalFilename = null;
      let fitError = null;
      try {
        originalFilename = await getOriginalFitFilename(a.id, token);
      } catch (error) {
        fitError = error.name || "Error";
        console.warn("FIT filename check failed for ride", a.id, fitError);
      }
      activities.push(compareOne(a, intervals, originalFilename, fitError));
    }
    const counts = {
      fit_originale_presente: 0, presente_strava: 0, presente_altro_file: 0,
      fit_non_trovato: 0, verifica_fit_non_riuscita: 0, verifica_fit_non_eseguita: 0
    };
    for (const a of activities) counts[a.confronto]++;
    return jsonResponse({
      success: true, version: "9.2", mode: "sola lettura",
      limit, offset: offsetRaw, total: activities.length,
      intervallo: { oldest: formatDate(oldest), newest: formatDate(newest) },
      counts, activities,
      avvertenza: "Il FIT viene letto temporaneamente per ricavare il nome. Solo external_id identico conferma la presenza; non_trovato non autorizza upload automatico."
    });
  } catch (error) {
    console.error("Comparison error:", error.name, error.message);
    return apiError("Confronto non riuscito", 502, { tipo: error.name });
  }
}


// ======================================================
// V8: caricamento ESPLICITO di un solo FIT di prova.
// Solo ride ID 300049279; nessun caricamento automatico o batch.
// Ricontrolla external_id subito prima dell'upload.
// ======================================================
async function uploadSingleTestFIT(request, env) {
  const origin = new URL(request.url).origin;
  if (request.headers.get("Origin") !== origin) {
    return apiError("Origine richiesta non autorizzata", 403);
  }
  if (!(request.headers.get("Content-Type") || "").startsWith("application/json")) {
    return apiError("Content-Type non valido", 415);
  }
  let body;
  try { body = await request.json(); } catch (_) { return apiError("JSON non valido", 400); }
  if (String(body?.rideId) !== "300049279" || body?.conferma !== "CARICA FIT 300049279") {
    return apiError("Conferma esplicita mancante o ID non autorizzato", 400);
  }
  if (!env.INTERVALS_API_KEY) return apiError("INTERVALS_API_KEY mancante", 503);
  try {
    // Recupero del FIT usando il percorso gia' verificato; nessun altro rideId ammesso.
    const fitUrl = new URL(request.url);
    fitUrl.searchParams.set("id", "300049279");
    const fitResponse = await downloadTestFIT(env, fitUrl);
    if (!fitResponse.ok || !fitResponse.headers.get("Content-Disposition")) {
      return apiError("FIT non scaricabile o non valido; upload annullato", 502);
    }
    const disposition = fitResponse.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="(ride-0-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.fit)"/i);
    if (!match) return apiError("Nome FIT originale non riconosciuto", 502);
    const filename = match[1];
    const date = filename.slice(7, 17);
    const oldest = new Date(date + "T00:00:00Z");
    oldest.setUTCDate(oldest.getUTCDate() - 1);
    const newest = new Date(date + "T00:00:00Z");
    newest.setUTCDate(newest.getUTCDate() + 1);
    const existing = await intervalsRequest(
      `/athlete/0/activities?oldest=${formatDate(oldest)}&newest=${formatDate(newest)}`, env
    );
    if (!existing.ok) return apiError("Controllo duplicati Intervals non riuscito; upload annullato", 502);
    const list = await existing.json();
    if (!Array.isArray(list)) return apiError("Formato attività Intervals non valido", 502);
    const duplicate = list.find(a => String(a.external_id ?? a.externalId ?? "").toLowerCase() === filename.toLowerCase());
    if (duplicate) return jsonResponse({
      success: false, stato: "gia_presente", filename, intervalsId: duplicate.id ?? null,
      message: "FIT già presente: nessun upload eseguito"
    }, 409);
    const bytes = await fitResponse.arrayBuffer();
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "application/octet-stream" }), filename);
    const params = new URLSearchParams({ name: filename, external_id: filename });
    const response = await fetch(INTERVALS_API + "/athlete/0/activities?" + params, {
      method: "POST",
      headers: { Authorization: "Basic " + btoa("API_KEY:" + env.INTERVALS_API_KEY), Accept: "application/json" },
      body: form,
      redirect: "manual",
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) return apiError("Intervals.icu ha rifiutato il caricamento", 502, { httpStatus: response.status });
    let result = null;
    try { result = await response.json(); } catch (_) { /* Risposta senza JSON */ }
    return jsonResponse({
      success: true, stato: "caricato", filename, rideId: 300049279,
      intervalsId: result?.activities?.[0]?.id ?? result?.id ?? null,
      message: "FIT inviato a Intervals.icu. Ricontrolla il calendario."
    });
  } catch (error) {
    console.error("Manual FIT upload error:", error.name);
    return apiError("Caricamento FIT non riuscito", 502, { tipo: error.name });
  }
}


// ======================================================
// V8.1: sincronizzazione manuale dei soli FIT mancanti.
// Massimo 5 attivita' esaminate per avvio. Nessun job automatico.
// ======================================================
async function uploadMissingOne(rideId, env) {
  const fitUrl = new URL("https://worker.invalid/api/igpsport/fit-download");
  fitUrl.searchParams.set("id", String(rideId));
  const fitResponse = await downloadTestFIT(env, fitUrl);
  if (!fitResponse.ok) throw new Error("FIT non scaricabile");
  const disposition = fitResponse.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename="(ride-0-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.fit)"/i);
  if (!match) throw new Error("Nome FIT non riconosciuto");
  const filename = match[1];
  const date = filename.slice(7, 17);
  const oldest = new Date(date + "T00:00:00Z");
  oldest.setUTCDate(oldest.getUTCDate() - 1);
  const newest = new Date(date + "T00:00:00Z");
  newest.setUTCDate(newest.getUTCDate() + 1);
  const existing = await intervalsRequest(
    `/athlete/0/activities?oldest=${formatDate(oldest)}&newest=${formatDate(newest)}`, env
  );
  if (!existing.ok) throw new Error("Controllo duplicati Intervals non riuscito");
  const list = await existing.json();
  if (!Array.isArray(list)) throw new Error("Risposta Intervals non valida");
  const duplicate = list.find(a => String(a.external_id ?? a.externalId ?? "").toLowerCase() === filename.toLowerCase());
  if (duplicate) return { rideId, filename, stato: "saltato_gia_presente", intervalsId: duplicate.id ?? null };
  const form = new FormData();
  form.append("file", new Blob([await fitResponse.arrayBuffer()], { type: "application/octet-stream" }), filename);
  const params = new URLSearchParams({ name: filename, external_id: filename });
  const response = await fetch(INTERVALS_API + "/athlete/0/activities?" + params, {
    method: "POST",
    headers: {
      Authorization: "Basic " + btoa("API_KEY:" + env.INTERVALS_API_KEY),
      Accept: "application/json"
    },
    body: form,
    redirect: "manual",
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error("Upload Intervals HTTP " + response.status);
  let result = null;
  try { result = await response.json(); } catch (_) { /* Risposta senza JSON */ }
  return {
    rideId, filename, stato: "caricato",
    intervalsId: result?.activities?.[0]?.id ?? result?.id ?? null
  };
}
async function syncMissingFits(request, env) {
  const origin = new URL(request.url).origin;
  if (request.headers.get("Origin") !== origin) return apiError("Origine non autorizzata", 403);
  if (!(request.headers.get("Content-Type") || "").startsWith("application/json")) return apiError("Content-Type non valido", 415);
  let body;
  try { body = await request.json(); } catch (_) { return apiError("JSON non valido", 400); }
  const limit = Number(body?.limit);
  const offset = Number(body?.offset ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 5 ||
      !Number.isInteger(offset) || offset < 0 || offset > 95 || offset + limit > 100 ||
      body?.conferma !== "SINCRONIZZA MANCANTI") {
    return apiError("Conferma o intervallo non validi (5 per batch, massimo 100)", 400);
  }
  if (!env.INTERVALS_API_KEY) return apiError("INTERVALS_API_KEY mancante", 503);
  // Nuovo confronto server-side al momento del click: non ci fidiamo di ID inviati dal browser.
  const compareUrl = new URL(request.url);
  compareUrl.searchParams.set("limit", String(limit));
  compareUrl.searchParams.set("offset", String(offset));
  const comparison = await getIGPSPORTComparison(compareUrl, env);
  if (!comparison.ok) return apiError("Confronto preliminare non riuscito; nessun upload", 502);
  const data = await comparison.json();
  if (!data.success || !Array.isArray(data.activities)) return apiError("Confronto non valido", 502);
  const missing = data.activities.filter(a => a.confronto === "fit_non_trovato");
  const results = [];
  for (const a of missing) {
    try { results.push(await uploadMissingOne(a.id, env)); }
    catch (error) {
      console.error("Sync FIT failed", String(a.id), error.name);
      results.push({ rideId: a.id, stato: "errore", messaggio: error.message });
    }
  }
  return jsonResponse({
    success: results.every(r => r.stato !== "errore"),
    version: "9.2", mode: "manuale", offset,
    analizzati: data.activities.length,
    mancantiPrimaDelCaricamento: missing.length,
    caricati: results.filter(r => r.stato === "caricato").length,
    saltati: results.filter(r => r.stato === "saltato_gia_presente").length,
    errori: results.filter(r => r.stato === "errore").length,
    risultati: results
  });
}


// ======================================================
// DROPBOX OAUTH: KV binding DROPBOX_AUTH, secrets DROPBOX_APP_KEY/SECRET.
// I refresh token non sono mai inviati al browser o ai log.
// Per ora solo controllo dei file, nessun upload Dropbox.
// ======================================================
const DROPBOX_FOLDER = "/Fit files";
function dropboxReady(env) {
  return Boolean(env.DROPBOX_AUTH && env.DROPBOX_APP_KEY && env.DROPBOX_APP_SECRET);
}
function dropboxRedirect(request) {
  return new URL("/api/dropbox/callback", request.url).toString();
}
async function startDropboxOAuth(request, env) {
  if (!dropboxReady(env)) return apiError("Configura DROPBOX_AUTH e i Secrets Dropbox", 503);
  const state = crypto.randomUUID() + crypto.randomUUID();
  await env.DROPBOX_AUTH.put("state:" + state, "1", { expirationTtl: 600 });
  const params = new URLSearchParams({
    client_id: env.DROPBOX_APP_KEY,
    response_type: "code",
    token_access_type: "offline",
    redirect_uri: dropboxRedirect(request),
    scope: "files.metadata.read files.content.write",
    state
  });
  return Response.redirect("https://www.dropbox.com/oauth2/authorize?" + params, 302);
}
async function finishDropboxOAuth(request, env) {
  if (!dropboxReady(env)) return apiError("Dropbox non configurato", 503);
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!state || !/^[0-9a-f-]{60,100}$/i.test(state) || !code) return apiError("Autorizzazione Dropbox non valida", 400);
  const valid = await env.DROPBOX_AUTH.get("state:" + state);
  if (valid !== "1") return apiError("Autorizzazione Dropbox scaduta o non valida", 403);
  await env.DROPBOX_AUTH.delete("state:" + state);
  const params = new URLSearchParams({
    code, grant_type: "authorization_code", client_id: env.DROPBOX_APP_KEY,
    client_secret: env.DROPBOX_APP_SECRET, redirect_uri: dropboxRedirect(request)
  });
  const response = await fetch("https://api.dropbox.com/oauth2/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params, redirect: "manual", signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) return apiError("Dropbox ha rifiutato l'autorizzazione", 502, { httpStatus: response.status });
  const data = await response.json();
  if (typeof data.refresh_token !== "string") return apiError("Refresh token Dropbox non disponibile", 502);
  await writeSecretKV(env,"refresh_token",data.refresh_token);
  return Response.redirect(new URL("/?dropbox=connected", request.url).toString(), 302);
}
async function getDropboxAccessToken(env) {
  if (!dropboxReady(env)) return null;
  const refresh = await readSecretKV(env,"refresh_token");
  if (!refresh) return null;
  const params = new URLSearchParams({
    grant_type: "refresh_token", refresh_token: refresh,
    client_id: env.DROPBOX_APP_KEY, client_secret: env.DROPBOX_APP_SECRET
  });
  const response = await fetch("https://api.dropbox.com/oauth2/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params, redirect: "manual", signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error("Dropbox refresh HTTP " + response.status);
  const data = await response.json();
  if (typeof data.access_token !== "string") throw new Error("Dropbox access token mancante");
  return data.access_token;
}
async function getDropboxStatus(env) {
  if (!dropboxReady(env)) return jsonResponse({ success: true, stato: "non_configurato" });
  const token = await readSecretKV(env,"refresh_token");
  return jsonResponse({ success: true, stato: token ? "collegato" : "non_collegato", cartella: DROPBOX_FOLDER });
}
async function checkDropboxFiles(request, env) {
  if (!dropboxReady(env)) return apiError("Dropbox non configurato", 503);
  let body;
  try { body = await request.json(); } catch (_) { return apiError("JSON non valido", 400); }
  const names = body?.filenames;
  if (!Array.isArray(names) || names.length > 20 || names.some(name =>
    typeof name !== "string" || !/^ride-0-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.fit$/i.test(name))) {
    return apiError("Elenco nomi FIT non valido (massimo 20)", 400);
  }
  try {
    const token = await getDropboxAccessToken(env);
    if (!token) return apiError("Dropbox non collegato", 409);
    const results = [];
    for (const filename of names) {
      const response = await fetch("https://api.dropboxapi.com/2/files/get_metadata", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ path: DROPBOX_FOLDER + "/" + filename }),
        redirect: "manual", signal: AbortSignal.timeout(15000)
      });
      if (response.ok) {
        const metadata = await response.json();
        results.push({ filename, stato: metadata[".tag"] === "file" ? "salvato" : "da_verificare" });
      } else if (response.status === 409) {
        // 409 puo' indicare file assente o un altro conflitto: leggere il tag.
        let detail = null;
        try { detail = await response.json(); } catch (_) {}
        const tag = detail?.error?.[".tag"];
        const missing = tag === "path" && detail?.error?.path?.[".tag"] === "not_found";
        results.push({ filename, stato: missing ? "mancante" : "da_verificare" });
      } else {
        results.push({ filename, stato: "da_verificare" });
      }
    }
    return jsonResponse({ success: true, results });
  } catch (error) {
    console.error("Dropbox check error:", error.name);
    return apiError("Controllo Dropbox non riuscito", 502);
  }
}

function getStatus(env) {
  return jsonResponse({
    application: "iGPSPORT Sync", version: "9.2",
    intervals: env.INTERVALS_API_KEY ? "configurato" : "non configurato",
    igpsport: env.IGPSPORT_USERNAME && env.IGPSPORT_PASSWORD ? "configurato" : "non configurato",
    dropbox: dropboxReady(env) ? "configurato" : "non collegato", mode: "sola lettura"
  });
}


// V9.2: backup manuale dei FIT originali in /Fit files (Full Dropbox).
// Il browser invia solo offset e limit; il server determina gli ID dalla lista iGPSPORT.
async function dropboxMetadata(token, filename) {
  const r=await fetch("https://api.dropboxapi.com/2/files/get_metadata",{
    method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
    body:JSON.stringify({path:DROPBOX_FOLDER+"/"+filename}),redirect:"manual",signal:AbortSignal.timeout(15000)
  });
  if(r.ok){const d=await r.json();return d[".tag"]==="file"?"presente":"incerto";}
  if(r.status===409){let d;try{d=await r.json()}catch{};return d?.error?.[".tag"]==="path" && d.error.path?.[".tag"]==="not_found"?"mancante":"incerto";}
  return "incerto";
}
async function backupDropbox(request,env) {
  if(!settingsRequestAllowed(request))return apiError("Origine non valida",403);
  if(!dropboxReady(env))return apiError("Dropbox non configurato",503);
  let body;try{body=await request.json()}catch{return apiError("JSON non valido",400)}
  const limit=Number(body?.limit),offset=Number(body?.offset);
  if(!Number.isInteger(limit)||limit<1||limit>5||!Number.isInteger(offset)||offset<0||offset>95||offset+limit>100||body?.conferma!=="BACKUP DROPBOX")return apiError("Intervallo non valido",400);
  let token;
  try{token=await getDropboxAccessToken(env)}catch{return apiError("Autorizzazione Dropbox non valida",502)}
  if(!token)return apiError("Dropbox non collegato",409);
  // Non usiamo Intervals per decidere i backup: anche i FIT gia' presenti in Intervals vanno archiviati.
  const listUrl=new URL(request.url);listUrl.searchParams.set("limit",String(limit));listUrl.searchParams.set("offset",String(offset));
  listUrl.searchParams.set("limit",String(offset+limit));
  const listResponse=await getIGPSPORTActivities(listUrl,env);
  if(!listResponse.ok)return apiError("Elenco iGPSPORT non disponibile; nessun backup",502);
  const list=await listResponse.json();
  const all=Array.isArray(list.activities)?list.activities:Array.isArray(list.data)?list.data:null;
  const activities=all?.slice(offset,offset+limit);
  if(!activities)return apiError("Formato elenco iGPSPORT non riconosciuto",502);
  const results=[];
  for(const a of activities){
    const id=a.id??a.rideId;
    try{
      if(!/^[1-9][0-9]{0,14}$/.test(String(id)))throw Error("ID non valido");
      const fitUrl=new URL(request.url);fitUrl.searchParams.set("id",String(id));
      const fit=await downloadTestFIT(env,fitUrl);
      if(!fit.ok)throw Error("FIT non scaricabile");
      const disposition=fit.headers.get("Content-Disposition")||"";
      const match=disposition.match(/filename="(ride-0-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.fit)"/i);
      if(!match)throw Error("Nome FIT non valido");
      const filename=match[1];
      const existing=await dropboxMetadata(token,filename);
      if(existing==="presente"){results.push({rideId:id,filename,stato:"gia_presente"});continue}
      if(existing!=="mancante")throw Error("Impossibile verificare duplicati Dropbox");
      const bytes=await fit.arrayBuffer();
      if(bytes.byteLength<14||bytes.byteLength>MAX_FIT_BYTES)throw Error("Dimensione FIT non valida");
      const upload=await fetch("https://content.dropboxapi.com/2/files/upload",{
        method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/octet-stream",
          "Dropbox-API-Arg":JSON.stringify({path:DROPBOX_FOLDER+"/"+filename,mode:"add",autorename:false,strict_conflict:true,mute:true})},
        body:bytes,redirect:"manual",signal:AbortSignal.timeout(30000)
      });
      if(upload.ok){results.push({rideId:id,filename,stato:"caricato"});continue}
      // Un conflitto puo' significare upload concorrente: ricontrolla, non sovrascrivere.
      if(upload.status===409 && await dropboxMetadata(token,filename)==="presente"){
        results.push({rideId:id,filename,stato:"gia_presente"});continue;
      }
      throw Error("Upload Dropbox HTTP "+upload.status);
    }catch(e){console.error("Dropbox backup failed",String(id),e.name);results.push({rideId:id,stato:"errore",messaggio:e.message})}
  }
  return jsonResponse({success:true,analizzati:activities.length,caricati:results.filter(x=>x.stato==="caricato").length,
    saltati:results.filter(x=>x.stato==="gia_presente").length,errori:results.filter(x=>x.stato==="errore").length,risultati:results});
}

// SETTINGS: AES-256-GCM, encrypted KV; no secret values returned to clients.
const SETTINGS_FIELDS = ["IGPSPORT_USERNAME","IGPSPORT_PASSWORD","INTERVALS_API_KEY","DROPBOX_APP_KEY","DROPBOX_APP_SECRET"];
function settingsAvailable(env) { return Boolean(env.SETTINGS_STORE && env.SETTINGS_ENCRYPTION_KEY); }
async function settingsKey(env) {
  const hex = env.SETTINGS_ENCRYPTION_KEY;
  if (typeof hex !== "string" || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error("SETTINGS_ENCRYPTION_KEY deve avere 64 caratteri esadecimali");
  const bytes = new Uint8Array(hex.match(/../g).map(x=>parseInt(x,16)));
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt","decrypt"]);
}
function encodeBytes(bytes) { return btoa(String.fromCharCode(...bytes)); }
function decodeBytes(str) { return Uint8Array.from(atob(str), c=>c.charCodeAt(0)); }
async function readSettings(env) {
  if (!settingsAvailable(env)) return {};
  const blob = await env.SETTINGS_STORE.get("settings:v1");
  if (!blob) return {};
  const obj = JSON.parse(blob);
  if (obj.v !== 1) throw new Error("Formato impostazioni sconosciuto");
  const plaintext = await crypto.subtle.decrypt({name:"AES-GCM",iv:decodeBytes(obj.iv)}, await settingsKey(env), decodeBytes(obj.data));
  const values = JSON.parse(new TextDecoder().decode(plaintext));
  return Object.fromEntries(SETTINGS_FIELDS.filter(k=>typeof values[k]==="string").map(k=>[k,values[k]]));
}
async function writeSettings(env, values) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv}, await settingsKey(env), new TextEncoder().encode(JSON.stringify(values)));
  await env.SETTINGS_STORE.put("settings:v1",JSON.stringify({v:1,iv:encodeBytes(iv),data:encodeBytes(new Uint8Array(ciphertext))}));
}
function settingsRequestAllowed(request) {
  const origin=request.headers.get("Origin");
  return origin === new URL(request.url).origin && request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json");
}
async function settingsApi(request,env,config) {
  if (request.method === "GET") {
    const fields=Object.fromEntries(SETTINGS_FIELDS.map(k=>[k,{configured:Boolean(config[k]),source:config[k] ? (env[k] ? "Cloudflare Secret / Settings" : "Settings") : "none"}]));
    return jsonResponse({success:true,storageReady:settingsAvailable(env),fields,dropboxConnected:Boolean(env.SETTINGS_STORE && await env.SETTINGS_STORE.get("refresh_token"))});
  }
  if (request.method !== "POST") return apiError("Metodo non consentito",405);
  if (!settingsRequestAllowed(request)) return apiError("Origine o formato richiesta non valido",403);
  if (!settingsAvailable(env)) return apiError("Configura SETTINGS_STORE e SETTINGS_ENCRYPTION_KEY in Cloudflare",503);
  let body;
  try { body=await request.json(); } catch { return apiError("JSON non valido",400); }
  if (!body || typeof body!=="object" || Array.isArray(body) || !SETTINGS_FIELDS.includes(body.field)) return apiError("Campo non consentito",400);
  if (typeof body.value!=="string" || body.value.length>4096 || (body.value && body.value.trim()!==body.value)) return apiError("Valore non valido",400);
  if (body.value.length===0) return apiError("Inserisci un valore. La rimozione non e' disponibile in questa versione.",400);
  const values=await readSettings(env);
  values[body.field]=body.value;
  await writeSettings(env,values);
  return jsonResponse({success:true,field:body.field,configured:true});
}

async function writeSecretKV(env,key,value) {
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=await crypto.subtle.encrypt({name:"AES-GCM",iv},await settingsKey(env),new TextEncoder().encode(value));
 await env.SETTINGS_STORE.put(key,JSON.stringify({v:1,iv:encodeBytes(iv),data:encodeBytes(new Uint8Array(data))}));
}
async function readSecretKV(env,key) {
 const raw=await env.SETTINGS_STORE.get(key);
 if(!raw)return null;
 const item=JSON.parse(raw);
 if(item.v!==1)throw new Error("Formato token Dropbox non valido");
 const decoded=await crypto.subtle.decrypt({name:"AES-GCM",iv:decodeBytes(item.iv)},await settingsKey(env),decodeBytes(item.data));
 return new TextDecoder().decode(decoded);
}


async function plannedRange(url,env){
  const from=url.searchParams.get("from"),to=url.searchParams.get("to");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from||"")||!/^\d{4}-\d{2}-\d{2}$/.test(to||""))return apiError("Date non valide",400);
  const a=Date.parse(from+"T00:00:00Z"),b=Date.parse(to+"T00:00:00Z");
  if(!Number.isFinite(a)||!Number.isFinite(b)||b<a||b-a>30*86400000)return apiError("Seleziona un intervallo massimo di 31 giorni",400);
  const r=await intervalsRequest("/athlete/0/events?oldest="+from+"&newest="+to,env);
  if(!r.ok)return r;
  const events=await r.json();if(!Array.isArray(events))return apiError("Calendario non valido",502);
  const types=new Set(["Ride","VirtualRide","MountainBikeRide","GravelRide","EBikeRide","EMountainBikeRide","TrackRide","Cyclocross"]);
  return jsonResponse({success:true,events:events.filter(e=>e.category==="WORKOUT"&&types.has(e.type)).map(e=>({id:e.id,name:e.name||"Allenamento",date:e.start_date_local,type:e.type,description:e.description||"",duration:e.workout_doc?.duration??null,steps:e.workout_doc?.steps?.length??0,workout_doc:e.workout_doc||null,structured:Boolean(e.workout_doc?.steps?.length)}))});
}


// V10.1: planned workout transfer, one workout per manual click.
const IGPS_WORKOUT_LIST = IGPSPORT_API + "mobile/api/WorkOut/CustomWorkout";
const IGPS_WORKOUT_EDIT = IGPSPORT_API + "mobile/api/WorkOut/EditCustomWorkOut";
function workoutRangeValid(from,to){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(from||"")||!/^\d{4}-\d{2}-\d{2}$/.test(to||""))return false;
 const a=Date.parse(from+"T00:00:00Z"),b=Date.parse(to+"T00:00:00Z");return Number.isFinite(a)&&Number.isFinite(b)&&b>=a&&b-a<=30*86400000;
}
async function fetchIgpWorkouts(env){
 const token=await igpsportLogin(env);
 const all=[];
 for(let page=1;page<=10;page++){
  const u=new URL(IGPS_WORKOUT_LIST);u.searchParams.set("PageIndex",String(page));u.searchParams.set("PageSize","50");
  const r=await fetch(u,{headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"manual",signal:AbortSignal.timeout(20000)});
  if(!r.ok)throw Error("iGPSPORT workout list HTTP "+r.status);
  const d=await r.json();if(d.code!==0||!Array.isArray(d.data?.items))throw Error("iGPSPORT workout list non compatibile");
  all.push(...d.data.items);if(d.data.items.length<50)break;
 }
 return {token,items:all};
}
function num(v){const n=Number(v);return v!==null&&v!==undefined&&v!==""&&Number.isFinite(n)?n:null}
function rangeTarget(raw,unit,withValue=false){
 if(!raw||typeof raw!=="object")return null;
 let lo=num(raw.start)??num(raw.value),hi=num(raw.end)??num(raw.value);
 if(lo===null&&hi===null)return null;
 lo=Math.round(lo??hi);hi=Math.round(hi??lo);if(lo>hi)[lo,hi]=[hi,lo];
 return {...(withValue?{value:0}:{}),unit,minValue:lo,maxValue:hi};
}
function mapIgpStep(s,i,depth=0){
 if(!s||typeof s!=="object"||depth>6)return null;
 if(s.reps&&Array.isArray(s.steps)&&s.steps.length){
  const reps=num(s.reps);if(!Number.isInteger(reps)||reps<1||reps>100)return null;
  const children=s.steps.map((x,j)=>mapIgpStep(x,j+1,depth+1));if(children.some(x=>!x))return null;
  return {type:"Repetition",name:String(s.text||"Ripetizione "+i).slice(0,64),uuid:crypto.randomUUID(),intensityClass:"Active",openDuration:"false",length:{unit:"Repetition",value:reps},steps:children};
 }
 const open=Boolean(s.until_lap_press);
 const dur=num(s.duration);if(!open&&(!Number.isInteger(dur)||dur<=0||dur>86400))return null;
 const intensity=String(s.intensity||"").toLowerCase();
 const intensityClass=s.warmup||intensity==="warmup"?"WarmUp":s.cooldown||intensity==="cooldown"?"CoolDown":["rest","recovery"].includes(intensity)?"Rest":"Active";
 const mapped={type:"Step",name:String(s.text||"Step "+i).slice(0,64),uuid:crypto.randomUUID(),intensityClass,openDuration:open?"true":"false"};
 if(!open)mapped.length={unit:"Second",value:dur};
 const power=s._power&&typeof s._power==="object"?rangeTarget(s._power,"PowerCustom",true):rangeTarget(s.power,s.power?.units?.toLowerCase()==="%ftp"?"PercentOfFTP":"PowerCustom",s.power?.units?.toLowerCase()!=="%ftp");
 const hr=rangeTarget(s._hr||s.hr,"HeartRateCustom");
 if(power)mapped.intensityTarget=power;else if(hr)mapped.intensityTarget=hr;
 const cadence=rangeTarget(s.cadence,"Cadence");if(cadence)mapped.cadenceTarget=cadence;
 return mapped;
}
function workoutDuration(steps){let total=0;for(const s of steps){if(s.type==="Repetition")total+=Number(s.length?.value||0)*workoutDuration(s.steps||[]);else if(s.openDuration!=="true")total+=Number(s.length?.value||0)}return total}
async function workoutStatus(request,env){
 if(!env.SETTINGS_STORE)return apiError("SETTINGS_STORE mancante",503);
 try{
  const live=await fetchIgpWorkouts(env);const mapped={};
  for(const item of live.items){const id=String(item.workoutId??item.id??"");if(id)mapped[id]=String(item.title??item.name??"")}
  return jsonResponse({success:true,items:live.items.map(x=>({id:x.workoutId??x.id,title:x.title??x.name??""}))});
 }catch(e){console.error("Workout status",e.name);return apiError("Elenco allenamenti iGPSPORT non disponibile: "+e.message,502)}
}
async function importWorkout(request,env){
 if(!settingsRequestAllowed(request))return apiError("Origine non valida",403);
 if(!env.SETTINGS_STORE)return apiError("SETTINGS_STORE mancante",503);
 let body;try{body=await request.json()}catch{return apiError("JSON non valido",400)}
 if(!workoutRangeValid(body?.from,body?.to)||!/^\d+$/.test(String(body?.eventId||""))||body?.conferma!=="IMPORTA WORKOUT")return apiError("Richiesta non valida",400);
 const r=await intervalsRequest("/athlete/0/events?oldest="+body.from+"&newest="+body.to,env);
 if(!r.ok)return apiError("Calendario Intervals non disponibile",502);
 const events=await r.json();if(!Array.isArray(events))return apiError("Calendario non valido",502);
 const e=events.find(x=>String(x.id)===String(body.eventId)&&x.category==="WORKOUT"&&["Ride","VirtualRide","MountainBikeRide","GravelRide","EBikeRide","EMountainBikeRide","TrackRide","Cyclocross"].includes(x.type));
 if(!e||!Array.isArray(e.workout_doc?.steps)||!e.workout_doc.steps.length)return apiError("Allenamento strutturato non trovato",404);
 const structure=e.workout_doc.steps.map((s,i)=>mapIgpStep(s,i+1));
 if(structure.some(x=>!x))return apiError("Passaggi non convertibili: nessun upload",422);
 try{
  const live=await fetchIgpWorkouts(env);
  const key="workout:event:"+String(e.id);
  const saved=await env.SETTINGS_STORE.get(key);
  const ids=new Set(live.items.map(x=>String(x.workoutId??x.id??"")));
  if(saved&&ids.has(saved))return jsonResponse({success:true,stato:"gia_presente",workoutId:saved});
  const title=String(e.name||"Allenamento").slice(0,64);
  if(live.items.some(x=>String(x.title??x.name??"").trim().toLowerCase()===title.trim().toLowerCase()))return apiError("Esiste gia' un allenamento con questo nome su iGPSPORT. Verifica manualmente per evitare duplicati.",409);
  const duration=num(e.workout_doc.duration);const totalTime=duration&&duration>0?Math.round(duration):workoutDuration(structure);
  const payload={data:{title,description:String(e.workout_doc.description||e.description||"").slice(0,500),totalTime,workoutType:"bike",sportBigType:1,allowDeletion:true,structure}};
  const upload=await fetch(IGPS_WORKOUT_EDIT,{method:"POST",headers:{Authorization:"Bearer "+live.token,"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify(payload),redirect:"manual",signal:AbortSignal.timeout(30000)});
  if(!upload.ok)return apiError("iGPSPORT ha rifiutato l'importazione",502,{httpStatus:upload.status});
  const result=await upload.json();const id=result?.data?.workoutId;
  if(result?.code!==0||!id)return apiError("Importazione non confermata da iGPSPORT",502);
  await env.SETTINGS_STORE.put(key,String(id));
  return jsonResponse({success:true,stato:"importato",workoutId:id});
 }catch(err){console.error("Workout import failed",err.name);return apiError("Importazione non riuscita: "+err.message,502)}
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    // Settings in KV override existing runtime secrets only when a field is explicitly saved.
    // Dropbox OAuth uses the same KV for state and refresh token.
    let stored;
    try { stored = await readSettings(env); }
    catch (e) { console.error("Settings decrypt failed:",e.name); return apiError("Impostazioni non leggibili: controlla la chiave di cifratura",503); }
    const runtimeEnv = {...env,...stored,DROPBOX_AUTH:env.SETTINGS_STORE || env.DROPBOX_AUTH};
    if (request.method === "POST" && path === "/api/dropbox/backup") return backupDropbox(request,runtimeEnv);
    if (request.method === "GET" && path === "/api/workouts/status") return workoutStatus(request,runtimeEnv);
    if (request.method === "POST" && path === "/api/workouts/import") return importWorkout(request,runtimeEnv);
    if (path === "/api/settings") return settingsApi(request,env,runtimeEnv);
    if (request.method === "GET" && path === "/api/dropbox/connect") return startDropboxOAuth(request, runtimeEnv);
    if (request.method === "GET" && path === "/api/dropbox/callback") return finishDropboxOAuth(request, runtimeEnv);
    if (request.method === "GET" && path === "/api/dropbox/status") return getDropboxStatus(runtimeEnv);
    if (request.method === "POST" && path === "/api/dropbox/check") return settingsRequestAllowed(request) ? checkDropboxFiles(request, runtimeEnv) : apiError("Origine non valida",403);
    if (request.method === "POST" && path === "/api/igpsport/sync-missing") {
      return syncMissingFits(request, runtimeEnv);
    }
    if (request.method === "POST" && path === "/api/igpsport/upload-test") {
      return uploadSingleTestFIT(request, runtimeEnv);
    }
    if (request.method === "GET") {
      if (path === "/api/status") return getStatus(runtimeEnv);
      if (path === "/api/activities") return getIntervalsActivities(url, runtimeEnv);
      if (path === "/api/planned") return getIntervalsPlanned(url, runtimeEnv);
      if (path === "/api/planned-range") return plannedRange(url,runtimeEnv);
      if (path === "/api/igpsport/activities") return getIGPSPORTActivities(url, runtimeEnv);
      if (path === "/api/igpsport/fields") return getIGPSPORTFields(runtimeEnv);
      if (path === "/api/igpsport/fit-check") return checkIGPSPORTFit(runtimeEnv);
      if (path === "/api/igpsport/fit-download") return downloadTestFIT(runtimeEnv, url);
      if (path === "/api/compare") return getIGPSPORTComparison(url, runtimeEnv);
    }
    if (path.startsWith("/api/")) return apiError("Funzione non implementata", 501);
    if (runtimeEnv.ASSETS) return runtimeEnv.ASSETS.fetch(request);
    return apiError("Binding ASSETS mancante", 503);
  }
};
