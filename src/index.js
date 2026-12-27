// iGPSPORT Sync V5.1 - DOWNLOAD FIT (nome originale) - Cloudflare Worker - SOLA LETTURA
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
    return jsonResponse({ success: true, source: "iGPSPORT", version: "5.1", total: activities.length, activities });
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
    return jsonResponse({ success: true, source: "iGPSPORT", version: "5.1", diagnostic: "nomi_campi", fields });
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
      version: "5.1",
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


// V5.1: download FIT per il SOLO rideId verificato 300049279.
// Il link firmato resta sul server. Nessun upload o salvataggio permanente.
const TEST_RIDE_ID = 300049279;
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

async function downloadTestFIT(env) {
  try {
    const token = await igpsportLogin(env);
    const urlResponse = await fetch(
      IGPSPORT_API + "web-gateway/web-analyze/activity/getDownloadUrl/" + TEST_RIDE_ID,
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
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.ant.fit",
        "Content-Disposition": 'attachment; filename="ride-0-2026-12-27-09-00-32.fit"',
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

function getStatus(env) {
  return jsonResponse({
    application: "iGPSPORT Sync", version: "5.1",
    intervals: env.INTERVALS_API_KEY ? "configurato" : "non configurato",
    igpsport: env.IGPSPORT_USERNAME && env.IGPSPORT_PASSWORD ? "configurato" : "non configurato",
    dropbox: "non collegato", mode: "sola lettura"
  });
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "GET") {
      if (path === "/api/status") return getStatus(env);
      if (path === "/api/activities") return getIntervalsActivities(url, env);
      if (path === "/api/planned") return getIntervalsPlanned(url, env);
      if (path === "/api/igpsport/activities") return getIGPSPORTActivities(url, env);
      if (path === "/api/igpsport/fields") return getIGPSPORTFields(env);
      if (path === "/api/igpsport/fit-check") return checkIGPSPORTFit(env);
      if (path === "/api/igpsport/fit-download") return downloadTestFIT(env);
    }
    if (path.startsWith("/api/")) return apiError("Funzione non implementata", 501);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return apiError("Binding ASSETS mancante", 503);
  }
};
