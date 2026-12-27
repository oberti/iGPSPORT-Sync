// ======================================================
// iGPSPORT SYNC V3
// Cloudflare Workers
//
// iGPSPORT: lettura allenamenti
// Intervals.icu: attività e pianificati
//
// Modalità: SOLA LETTURA
// ======================================================

const INTERVALS_API = "https://intervals.icu/api/v1";

const IGPSPORT_API =
  "https://prod.zh.igpsport.com/service/";

// ======================================================
// RISPOSTE JSON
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

// ======================================================
// GESTIONE ERRORI
// ======================================================

function apiError(message, status = 502, details = {}) {
  return jsonResponse({
    success: false,
    error: message,
    ...details
  }, status);
}

// ======================================================
// GESTIONE DATE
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

  if (raw === null) {
    return fallback;
  }

  const number = Number(raw);

  if (!Number.isInteger(number) || number < 1) {
    return fallback;
  }

  return Math.min(number, maximum);
}

// ======================================================
// INTERVALS.ICU - AUTENTICAZIONE
// ======================================================

async function intervalsRequest(path, env) {

  if (!env.INTERVALS_API_KEY) {
    return apiError(
      "INTERVALS_API_KEY mancante",
      503
    );
  }

  const credentials =
    "API_KEY:" + env.INTERVALS_API_KEY;

  const authorization =
    "Basic " + btoa(credentials);

  try {

    const response = await fetch(
      INTERVALS_API + path,
      {
        method: "GET",
        headers: {
          "Authorization": authorization,
          "Accept": "application/json"
        },
        redirect: "manual"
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

    const data = await response.json();

    return jsonResponse(data);

  } catch (error) {

    console.error(
      "Intervals error:",
      error.name,
      error.message
    );

    return apiError(
      "Connessione a Intervals.icu non riuscita",
      502,
      { tipo: error.name }
    );
  }
}

// ======================================================
// INTERVALS.ICU - ATTIVITÀ COMPLETATE
// ======================================================

async function getIntervalsActivities(url, env) {

  const days = getNumber(
    url,
    "days",
    30,
    365
  );

  const dates = dateRange(days);

  const path =
    "/athlete/0/activities" +
    "?oldest=" + dates.oldest +
    "&newest=" + dates.newest;

  return intervalsRequest(path, env);
}

// ======================================================
// INTERVALS.ICU - ALLENAMENTI PIANIFICATI
// ======================================================

async function getIntervalsPlanned(url, env) {

  const days = getNumber(
    url,
    "days",
    7,
    90
  );

  const dates = dateRange(days, true);

  const path =
    "/athlete/0/events" +
    "?oldest=" + dates.oldest +
    "&newest=" + dates.newest;

  const response = await intervalsRequest(
    path,
    env
  );

  if (!response.ok) {
    return response;
  }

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
// IGPSPORT - AUTENTICAZIONE
// ======================================================

async function igpsportLogin(env) {

  if (
    !env.IGPSPORT_USERNAME ||
    !env.IGPSPORT_PASSWORD
  ) {
    throw new Error(
      "Credenziali iGPSPORT mancanti nei Secrets"
    );
  }

  const loginUrl =
    IGPSPORT_API + "auth/account/login";

  const response = await fetch(loginUrl, {
    method: "POST",

    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json"
    },

    body: JSON.stringify({
      appId: "igpsport-web",
      username: env.IGPSPORT_USERNAME,
      password: env.IGPSPORT_PASSWORD
    }),

    redirect: "manual"
  });

  if (!response.ok) {
    throw new Error(
      "iGPSPORT login HTTP " + response.status
    );
  }

  const result = await response.json();

  const token =
    result?.data?.access_token ||
    result?.data?.accessToken ||
    result?.access_token;

  if (!token) {
    throw new Error(
      "iGPSPORT non ha restituito un access token"
    );
  }

  return token;
}

// ======================================================
// IGPSPORT - NORMALIZZAZIONE ATTIVITÀ
// ======================================================

function extractActivities(result) {

  const data = result?.data;

  if (Array.isArray(data)) {
    return data;
  }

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
    "Elenco attività non trovato nella risposta iGPSPORT"
  );
}

function normalizeActivity(activity) {

  return {
    id:
      activity.rideId ??
      activity.ride_id ??
      activity.id ??
      null,

    nome:
      activity.title ??
      activity.name ??
      activity.rideName ??
      "Allenamento",

    data:
      activity.startTime ??
      activity.startDate ??
      activity.rideTime ??
      activity.start_time ??
      null,

    distanza:
      activity.distance ??
      activity.totalDistance ??
      null,

    durata:
      activity.duration ??
      activity.totalTime ??
      activity.movingTime ??
      null,

    tipo:
      activity.sportType ??
      activity.type ??
      "Ride"
  };
}

// ======================================================
// IGPSPORT - LETTURA ALLENAMENTI
// ======================================================

async function getIGPSPORTActivities(url, env) {

  const limit = getNumber(
    url,
    "limit",
    20,
    1000
  );

  try {

    // 1. Login
    const token = await igpsportLogin(env);

    // 2. Lettura paginata
    const allActivities = [];

    const pageSize = 20;

    const maxPages = Math.ceil(
      limit / pageSize
    );

    for (
      let page = 1;
      page <= maxPages;
      page++
    ) {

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
          "Authorization": "Bearer " + token,
          "Accept": "application/json"
        },

        redirect: "manual"
      });

      if (!response.ok) {
        throw new Error(
          "iGPSPORT attività HTTP " +
          response.status
        );
      }

      const result = await response.json();

      const activities = extractActivities(result);

      allActivities.push(...activities);

      if (activities.length < pageSize) {
        break;
      }
    }

    // 3. Rimuove eventuali ID duplicati
    const unique = new Map();

    for (const activity of allActivities) {

      const normalized = normalizeActivity(activity);

      if (normalized.id !== null) {
        unique.set(
          String(normalized.id),
          normalized
        );
      }
    }

    // 4. Risultato
    const activities = Array.from(
      unique.values()
    ).slice(0, limit);

    return jsonResponse({
      success: true,
      source: "iGPSPORT",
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
        dettaglio:
          "Controlla i log Cloudflare per il messaggio tecnico."
      }
    );
  }
}

// ======================================================
// STATO COLLEGAMENTI
// ======================================================

function getStatus(env) {

  const intervalsConfigured =
    Boolean(env.INTERVALS_API_KEY);

  const igpsportConfigured =
    Boolean(
      env.IGPSPORT_USERNAME &&
      env.IGPSPORT_PASSWORD
    );

  return jsonResponse({
    application: "iGPSPORT Sync",

    version: "3.0",

    intervals: intervalsConfigured
      ? "configurato"
      : "non configurato",

    igpsport: igpsportConfigured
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

    // Stato collegamenti
    if (
      request.method === "GET" &&
      path === "/api/status"
    ) {
      return getStatus(env);
    }

    // Attività Intervals.icu
    if (
      request.method === "GET" &&
      path === "/api/activities"
    ) {
      return getIntervalsActivities(url, env);
    }

    // Allenamenti pianificati Intervals.icu
    if (
      request.method === "GET" &&
      path === "/api/planned"
    ) {
      return getIntervalsPlanned(url, env);
    }

    // Attività iGPSPORT
    if (
      request.method === "GET" &&
      path === "/api/igpsport/activities"
    ) {
      return getIGPSPORTActivities(url, env);
    }

    // API non disponibili
    if (path.startsWith("/api/")) {
      return apiError(
        "Funzione non ancora implementata",
        501
      );
    }

    // Interfaccia web
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return apiError(
      "Binding ASSETS mancante",
      503
    );
  }
};
