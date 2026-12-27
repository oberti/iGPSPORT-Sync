const API = 'https://intervals.icu/api/v1';
const json = (data, status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
async function intervals(path, env) {
  if (!env.INTERVALS_API_KEY) return json({error:'Secret INTERVALS_API_KEY mancante'},503);
  const auth = btoa('API_KEY:' + env.INTERVALS_API_KEY);
  try {
    const r = await fetch(API + path, {headers:{Authorization:'Basic '+auth,Accept:'application/json'},redirect:'error'});
    if (!r.ok) return json({error:r.status===401?'API key non valida':`Intervals.icu ha risposto HTTP ${r.status}`},502);
    return json(await r.json());
 } catch (error) {
  console.error("Intervals API failure:", error.name, error.message);

  return json({
    error: "Errore nella comunicazione con Intervals.icu",
    tipo: error.name,
    dettaglio: error.message
  }, 502);
}
export default {
  async fetch(request, env) {
    const u = new URL(request.url);
    if (u.pathname==='/api/status') return json({intervals:env.INTERVALS_API_KEY?'configurato':'non configurato',igpsport:'non collegato',dropbox:'non collegato',mode:'sola lettura'});
    if (request.method==='GET' && u.pathname==='/api/activities') {
      const days=Math.min(365,Math.max(1,Number.parseInt(u.searchParams.get('days')||'30',10)||30));
      const newest=new Date(), oldest=new Date(newest.getTime()-days*86400000);
      return intervals(`/athlete/0/activities?oldest=${oldest.toISOString().slice(0,10)}&newest=${newest.toISOString().slice(0,10)}`,env);
    }
    if (request.method==='GET' && u.pathname==='/api/planned') {
      const days=Math.min(90,Math.max(1,Number.parseInt(u.searchParams.get('days')||'7',10)||7));
      const today=new Date(), end=new Date(today.getTime()+days*86400000);
      const r=await intervals(`/athlete/0/events?oldest=${today.toISOString().slice(0,10)}&newest=${end.toISOString().slice(0,10)}`,env);
      if (!r.ok) return r;
      const events=await r.json();
      return json(Array.isArray(events)?events.filter(x=>x.category==='WORKOUT'):[]);
    }
    if (u.pathname.startsWith('/api/')) return json({error:'Funzione non ancora implementata'},501);
    return env.ASSETS.fetch(request);
  }
};
