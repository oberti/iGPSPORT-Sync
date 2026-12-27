// ======================================================
// iGPSPORT SYNC V2.1
// Cloudflare Workers
// Intervals.icu API - Lettura attività e allenamenti
// ======================================================

const API_BASE = "https://intervals.icu/api/v1";

// ------------------------------------------------------
// Risposte JSON
// ------------------------------------------------------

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

// ------------------------------------------------------
// Gestione date
// ------------------------------------------------------

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function getDateRange(days, future = false) {
  const today = new Date();

  const other = new Date(today);

  if (future) {
    other.setUTCDate(other.getUTCDate() + days);

    return {
      oldest: formatDate(today),
      newest: formatDate(other)
    };
  }

  other.setUTCDate(other.getUTCDate() - days);

  return {
    oldest: formatDate(other),
    newest: formatDate(today)
  };
}

// ------------------------------------------------------
// Validazione parametri
// ------------------------------------------------------

function getDays(url, defaultValue, maximum) {
  const raw = url.searchParams.get("days");

  if (raw === null) {
    return defaultValue;
  }

  const days = Number(raw);

  if (!Number.isInteger(days) || days < 1) {
    return defaultValue;
  }

  return Math.min(days, maximum);
}

// ------------------------------------------------------
// Connessione Intervals.icu
// ------------------------------------------------------

async function intervalsRequest(path, env) {

  if (!env.INTERVALS_API_KEY) {
    return jsonResponse({
      error: "INTERVALS_API_KEY mancante",
      dettaglio: "Controlla i Secrets del Worker in Production."
    }, 503);
  }

  const credentials = "API_KEY:" + env.INTERVALS_API_KEY;

  const authorization = "Basic " + btoa(credentials);

  try {

    const response = await fetch(API_BASE + path, {
      method: "GET",
      headers: {
        "Authorization": authorization,
        "Accept": "application/json"
      },
      redirect: "manual"
    });

    // Autenticazione non riuscita
    if (response.status === 401) {
      return jsonResponse({
        error: "Autenticazione Intervals.icu fallita",
        httpStatus: 401,
        dettaglio: "Controlla la validità della API Key."
      }, 502);
    }

    // Accesso negato
    if (response.status === 403) {
      return jsonResponse({
        error: "Accesso Intervals.icu negato",
        httpStatus: 403
      }, 502);
    }

    // Redirect inatteso
    if (
      response.status >= 300 &&
      response.status < 400
    ) {
      return jsonResponse({
        error: "Redirect inatteso da Intervals.icu",
        httpStatus: response.status
      }, 502);
    }

    // Altri errori HTTP
    if (!response.ok) {
      return jsonResponse({
        error: "Errore API Intervals.icu",
        httpStatus: response.status,
        dettaglio: "La richiesta è stata rifiutata dal server."
      }, 502);
    }

    // Lettura risposta
    const text = await response.text();

    let data;

    try {
      data = JSON.parse(text);
    } catch (parseError) {

      console.error(
        "Intervals JSON parsing error:",
        parseError.name
      );

      return jsonResponse({
        error: "Risposta Intervals.icu non valida",
        tipo: parseError.name,
        dettaglio: "Il server non ha restituito JSON valido."
      }, 502);
    }

    return jsonResponse(data);

  } catch (error) {

    // Diagnostica lato Cloudflare
    console.error(
      "Intervals connection failure:",
      error.name,
      error.message
    );

    return jsonResponse({
      error: "Connessione a Intervals.icu non riuscita",
      tipo: error.name || "UnknownError",
      dettaglio: "Controlla i log del Worker per la causa tecnica."
    }, 502);
  }
}

// ------------------------------------------------------
// Stato collegamenti
// ------------------------------------------------------

function getStatus(env) {

  return jsonResponse({
    application: "iGPSPORT Sync",
    version: "2.1",

    intervals: env.INTERVALS_API_KEY
      ? "configurato"
      : "non configurato",

    igpsport: "non collegato",

    dropbox: "non collegato",

    mode: "sola lettura"
  });
}

// ------------------------------------------------------
// Attività completate
// ------------------------------------------------------

async function getActivities(url, env) {

  const days = getDays(url, 30, 365);

  const dates = getDateRange(days, false);

  const path =
    "/athlete/0/activities" +
    "?oldest=" + dates.oldest +
    "&newest=" + dates.newest;

  return await intervalsRequest(path, env);
}

// ------------------------------------------------------
// Allenamenti pianificati
// ------------------------------------------------------

async function getPlanned(url, env) {

  const days = getDays(url, 7, 90);

  const dates = getDateRange(days, true);

  const path =
    "/athlete/0/events" +
    "?oldest=" + dates.oldest +
    "&newest=" + dates.newest;

  const response = await intervalsRequest(path, env);

  if (!response.ok) {
    return response;
  }

  const events = await response.json();

  if (!Array.isArray(events)) {
    return jsonResponse({
      error: "Formato calendario non valido"
    }, 502);
  }

  const workouts = events.filter(
    event => event.category === "WORKOUT"
  );

  return jsonResponse(workouts);
}

// ------------------------------------------------------
// Cloudflare Worker
// ------------------------------------------------------

export default {

  async fetch(request, env) {

    const url = new URL(request.url);

    const path = url.pathname;

    // Stato applicazione
    if (
      request.method === "GET" &&
      path === "/api/status"
    ) {
      return getStatus(env);
    }

    // Attività completate
    if (
      request.method === "GET" &&
      path === "/api/activities"
    ) {
      return await getActivities(url, env);
    }

    // Allenamenti pianificati
    if (
      request.method === "GET" &&
      path === "/api/planned"
    ) {
      return await getPlanned(url, env);
    }

    // API non ancora disponibili
    if (path.startsWith("/api/")) {
      return jsonResponse({
        error: "Funzione non ancora implementata"
      }, 501);
    }

    // Interfaccia web
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse({
      error: "Binding ASSETS mancante"
    }, 503);
  }
};
