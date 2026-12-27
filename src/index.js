// ======================================================
// iGPSPORT SYNC V4
// Cloudflare Workers
//
// iGPSPORT: lettura e analisi dati disponibili
// Intervals.icu: attività e allenamenti pianificati
//
// MODALITÀ: SOLA LETTURA
// ======================================================

const INTERVALS_API = "https://intervals.icu/api/v1";

const IGPSPORT_API =
  "https://prod.en.igpsport.com/service/";

// ======================================================
// RISPOSTE
// ======================================================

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
  return jsonResponse({
    success: false,
    error: message,
    ...details
  }, status);
}

// ======================================================
// DATE E PARAMETRI
// ======================================================

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function dateRange(days, future = false) {
  const today = new Date();
  const other = new Date(today);

  other.setUTCDate(
    other.getUTCDate() + (future ? days : -days)
  );

  return future
    ? {
        oldest: formatDate(today),
        newest: formatDate(other)
      }
    : {
        oldest: formatDate(other),
        newest: formatDate(today)
      };
}

function getNumber(url, name, fallback, maximum) {
  const raw = url.searchParams.get(name);

  if (raw === null) return fallback;

  const number = Number(raw);

  if (!Number.isInteger(number) || number < 1) {
    return fallback;
  }

  return Math.min(number, maximum);
}

// ======================================================
// INTERVALS.ICU
// ======================================================

async function intervalsRequest(path, env) {

  if (!env.INTERVALS_API_KEY) {
    return apiError(
      "INTERVALS_API_KEY mancante",
      503
    );
  }

  const authorization =
    "Basic " +
    btoa("API_KEY:" + env.INTERVALS_API_KEY);

  try {
    const response = await fetch(
      INTERVALS_API + path,
      {
        method: "GET",
        headers: {
          Authorization: authorization,
          Accept: "application/json"
        },
        redirect: "manual",
        signal: AbortSignal.timeout(20000)
      }
    );

    if (response.status === 401) {
      return apiError(
        "API Key Intervals.icu non valida",
        502,
        { httpStatus: 401 }
      );
    }

    if (!response.ok) {
      return apiError(
        "Errore API Intervals.icu",
        502,
        { httpStatus: response.status }
      );
    }

    return jsonResponse(await response.json());

  } catch (error) {
    console.error(
      "Intervals error:",
      error.name
    );

    return apiError(
      "Connessione a Intervals.icu non riuscita"
    );
  }
}

async function getIntervalsActivities(url, env) {

  const days = getNumber(url, "days", 30, 365);
  const dates = dateRange(days);

  return intervalsRequest(
    "/athlete/0/activities" +
    "?oldest=" + dates.oldest +
    "&newest=" + dates.newest,
    env
  );
}

async function getIntervalsPlanned(url, env) {

  const days = getNumber(url, "days", 7, 90);
  const dates = dateRange(days, true);

  const response = await intervalsRequest(
    "/athlete/0/events" +
    "?oldest=" + dates.oldest +
    "&newest=" + dates.newest,
    env
  );

  if (!response.ok) return response;

  const events = await response.json();

  if (!Array.isArray(events)) {
    return apiError(
      "Formato calendario Intervals.icu non valido"
    );
  }

  return jsonResponse(
    events.filter(
      event => event.category === "WORKOUT"
    )
  );
}

// ======================================================
// IGPSPORT - LOGIN
// ======================================================

async function igpsportLogin(env) {

  if (
    !env.IGPSPORT_USERNAME ||
    !env.IGPSPORT_PASSWORD
  ) {
    throw new Error(
      "Credenziali iGPSPORT mancanti"
    );
  }

  const response = await fetch(
    IGPSPORT_API + "auth/account/login",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        appId: "igpsport-web",
        username: env.IGPSPORT_USERNAME,
        password: env.IGPSPORT_PASSWORD
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(20000)
    }
  );

  if (!response.ok) {
    throw new Error(
      "iGPSPORT login HTTP " + response.status
    );
  }

  const result = await response.json();

  const token =
    result?.data?.access_token ??
    result?.data?.accessToken ??
    result?.access_token;

  if (!token) {
    throw new Error(
      "Token iGPSPORT non disponibile"
    );
  }

  return token;
}

// ======================================================
// IGPSPORT - ESTRAZIONE ELENCO
// ======================================================

function extractActivities(result) {

  const data = result?.data;

  if (Array.isArray(data)) return data;

  if (!data || typeof data !== "object") {
    throw new Error(
      "Formato risposta iGPSPORT non riconosciuto"
    );
  }

  const candidates = [
    data.records,
    data.list,
    data.rows,
    data.activities,
    data.activityList,
    data.page?.records,
    data.page?.list
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    "Elenco attività iGPSPORT non trovato"
  );
}

// ======================================================
// FUNZIONI DI LETTURA CAMPI
// ======================================================

function firstValue(object, keys) {

  for (const key of keys) {
    const value = object?.[key];

    if (
      value !== undefined &&
      value !== null &&
      value !== ""
    ) {
      return value;
    }
  }

  return null;
}

function numericValue(object, keys) {

  const value = firstValue(object, keys);

  if (value === null) return null;

  if (typeof value === "boolean") return null;

  const number = Number(value);

  return Number.isFinite(number)
    ? number
    : null;
}

function textValue(object, keys, fallback = null) {

  const value = firstValue(object, keys);

  if (value === null) return fallback;

  if (
    typeof value === "object" ||
    typeof value === "boolean"
  ) {
    return fallback;
  }

  return String(value);
}

// ======================================================
// IGPSPORT - NORMALIZZAZIONE COMPLETA
// ======================================================

function normalizeActivity(a) {

  return {

    // IDENTIFICAZIONE

    id: firstValue(a, [
      "rideId",
      "ride_id",
      "activityId",
      "id"
    ]),

    nome: textValue(a, [
      "title",
      "name",
      "rideName",
      "activityName",
      "sportName"
    ], "Allenamento"),

    tipo: textValue(a, [
      "sportType",
      "activityType",
      "type"
    ], "Ride"),

    // DATA E ORA

    data: firstValue(a, [
      "startTime",
      "startDate",
      "rideTime",
      "start_time",
      "sportDate",
      "date"
    ]),

    // DISTANZA
    // Unità originale da verificare

    distanza: numericValue(a, [
      "distance",
      "totalDistance",
      "rideDistance",
      "sportDistance",
      "distanceTotal"
    ]),

    // TEMPI
    // Unità originale da verificare

    durata: numericValue(a, [
      "duration",
      "totalTime",
      "movingTime",
      "rideDuration",
      "sportTime",
      "elapsedTime"
    ]),

    tempoMovimento: numericValue(a, [
      "movingTime",
      "moveTime",
      "movingDuration"
    ]),

    // VELOCITÀ

    velocitaMedia: numericValue(a, [
      "avgSpeed",
      "averageSpeed",
      "speedAvg"
    ]),

    velocitaMassima: numericValue(a, [
      "maxSpeed",
      "maximumSpeed",
      "speedMax"
    ]),

    // DISLIVELLO

    dislivelloPositivo: numericValue(a, [
      "totalAscent",
      "ascent",
      "elevationGain",
      "climb",
      "totalClimb"
    ]),

    dislivelloNegativo: numericValue(a, [
      "totalDescent",
      "descent",
      "elevationLoss"
    ]),

    altitudineMassima: numericValue(a, [
      "maxAltitude",
      "maximumAltitude",
      "maxElevation"
    ]),

    altitudineMinima: numericValue(a, [
      "minAltitude",
      "minimumAltitude",
      "minElevation"
    ]),

    // FREQUENZA CARDIACA

    frequenzaCardiacaMedia: numericValue(a, [
      "avgHeartRate",
      "averageHeartRate",
      "avgHr",
      "averageHr"
    ]),

    frequenzaCardiacaMassima: numericValue(a, [
      "maxHeartRate",
      "maximumHeartRate",
      "maxHr"
    ]),

    // POTENZA

    potenzaMedia: numericValue(a, [
      "avgPower",
      "averagePower",
      "powerAvg"
    ]),

    potenzaMassima: numericValue(a, [
      "maxPower",
      "maximumPower",
      "powerMax"
    ]),

    potenzaNormalizzata: numericValue(a, [
      "normalizedPower",
      "normalPower",
      "np"
    ]),

    // CADENZA

    cadenzaMedia: numericValue(a, [
      "avgCadence",
      "averageCadence",
      "avgRpm"
    ]),

    cadenzaMassima: numericValue(a, [
      "maxCadence",
      "maximumCadence",
      "maxRpm"
    ]),

    // ENERGIA

    calorie: numericValue(a, [
      "calories",
      "calorie",
      "totalCalories",
      "kcal"
    ]),

    // TEMPERATURA

    temperaturaMedia: numericValue(a, [
      "avgTemperature",
      "averageTemperature",
      "avgTemp"
    ]),

    temperaturaMassima: numericValue(a, [
      "maxTemperature",
      "maxTemp"
    ]),

    // ALTRI INDICATORI

    trainingStress: numericValue(a, [
      "tss",
      "trainingStressScore"
    ]),

    intensityFactor: numericValue(a, [
      "if",
      "intensityFactor"
    ]),

    // DISPOSITIVO

    dispositivo: textValue(a, [
      "deviceName",
      "deviceModel",
      "deviceType"
    ]),

    // FILE FIT
    // Solo disponibilità indicativa.
    // Non viene effettuato alcun download.

    fitDisponibile: Boolean(
      firstValue(a, [
        "fitUrl",
        "fitFileUrl",
        "fileUrl",
        "fitFileId"
      ])
    )
  };
}

// ======================================================
// IGPSPORT - LETTURA PAGINATA
// ======================================================

async function fetchIGPSPORTActivities(limit, env) {

  const token = await igpsportLogin(env);

  const allActivities = [];

  const pageSize = 20;

  const maxPages = Math.ceil(limit / pageSize);

  for (let page = 1; page <= maxPages; page++) {

    const params = new URLSearchParams({
      pageNo: String(page),
      pageSize: String(pageSize),
      sort: "1",
      reqType: "0"
    });

    const endpoint =
      IGPSPORT_API +
      "web-gateway/web-analyze/activity/queryMyActivity?" +
      params.toString();

    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json"
      },
      redirect: "manual",
      signal: AbortSignal.timeout(20000)
    });

    if (!response.ok) {
      throw new Error(
        "iGPSPORT attività HTTP " + response.status
      );
    }

    const result = await response.json();

    const activities = extractActivities(result);

    allActivities.push(...activities);

    if (activities.length < pageSize) {
      break;
    }
  }

  const unique = new Map();

  for (const activity of allActivities) {

    const id = firstValue(activity, [
      "rideId",
      "ride_id",
      "activityId",
      "id"
    ]);

    if (id !== null) {
      unique.set(String(id), activity);
    }
  }

  return Array.from(unique.values()).slice(0, limit);
}

// ======================================================
// IGPSPORT - RISPOSTA ATTIVITÀ
// ======================================================

async function getIGPSPORTActivities(url, env) {

  const limit = getNumber(
    url,
    "limit",
    20,
    1000
  );

  try {

    const rawActivities =
      await fetchIGPSPORTActivities(limit, env);

    const activities =
      rawActivities.map(normalizeActivity);

    return jsonResponse({
      success: true,
      source: "iGPSPORT",
      version: "4.0",
      total: activities.length,
      activities
    });

  } catch (error) {

    console.error(
      "iGPSPORT error:",
      error.name,
      error.message
    );

    return apiError(
      "Lettura iGPSPORT non riuscita",
      502,
      {
        tipo: error.name,
        dettaglio: "Controlla i log Cloudflare"
      }
    );
  }
}

// ======================================================
// IGPSPORT - DIAGNOSTICA CAMPI
//
// Restituisce soltanto i NOMI dei campi.
// Non restituisce valori grezzi, token o URL.
// ======================================================

async function getIGPSPORTFields(env) {

  try {

    const activities =
      await fetchIGPSPORTActivities(1, env);

    if (!activities.length) {
      return jsonResponse({
        success: true,
        message: "Nessuna attività disponibile",
        fields: []
      });
    }

    const activity = activities[0];

    const fields = Object.keys(activity)
      .sort()
      .map(key => {

        const value = activity[key];

        let type = typeof value;

        if (value === null) {
          type = "null";
        } else if (Array.isArray(value)) {
          type = "array";
        }

        return {
          campo: key,
          tipo: type,
          valorizzato:
            value !== null &&
            value !== undefined &&
            value !== ""
        };
      });

    return jsonResponse({
      success: true,
      source: "iGPSPORT",
      version: "4.0",
      diagnostic: "nomi_campi",
      fields
    });

  } catch (error) {

    console.error(
      "iGPSPORT fields error:",
      error.name,
      error.message
    );

    return apiError(
      "Diagnostica iGPSPORT non riuscita",
      502
    );
  }
}

// ======================================================
// STATO COLLEGAMENTI
// ======================================================

function getStatus(env) {

  return jsonResponse({
    application: "iGPSPORT Sync",
    version: "4.0",

    intervals: env.INTERVALS_API_KEY
      ? "configurato"
      : "non configurato",

    igpsport:
      env.IGPSPORT_USERNAME &&
      env.IGPSPORT_PASSWORD
        ? "configurato"
        : "non configurato",

    dropbox: "non collegato",

    mode: "sola lettura"
  });
}

// ======================================================
// CLOUDFLARE WORKER
// ======================================================

export default {

  async fetch(request, env) {

    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "GET") {

      if (path === "/api/status") {
        return getStatus(env);
      }

      if (path === "/api/activities") {
        return getIntervalsActivities(url, env);
      }

      if (path === "/api/planned") {
        return getIntervalsPlanned(url, env);
      }

      if (path === "/api/igpsport/activities") {
        return getIGPSPORTActivities(url, env);
      }

      if (path === "/api/igpsport/fields") {
        return getIGPSPORTFields(env);
      }
    }

    if (path.startsWith("/api/")) {
      return apiError(
        "Funzione non implementata",
        501
      );
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return apiError(
      "Binding ASSETS mancante",
      503
    );
  }
};
