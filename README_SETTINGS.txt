iGPSPORT Sync V9.1 - Settings

1. Cloudflare Workers > KV: crea namespace (es. IGPSPORT_SETTINGS).
2. Nel Worker > Settings > Bindings: aggiungi KV namespace binding con nome SETTINGS_STORE.
3. Nel Worker > Settings > Variables and Secrets: crea Secret runtime SETTINGS_ENCRYPTION_KEY con 64 caratteri esadecimali casuali (32 byte). Genera localmente con openssl rand -hex 32 o con un generatore crittografico affidabile. NON inserirlo in GitHub o in chat.
4. Carica src/index.js e public/index.html + public/settings.html nel repository, nei rispettivi percorsi. Esegui deploy.
5. Mantieni Cloudflare Access su tutto il sito. Accedi a /settings.html.
6. Le credenziali gia' presenti nei Secrets runtime restano valide finche' non le sovrascrivi dai Settings.
7. Per Dropbox: crea una Dropbox App con App folder, permessi files.metadata.read e files.content.write e redirect URI https://igpsport-sync.manuel-oberti.workers.dev/api/dropbox/callback; salva App key e App secret nella pagina Settings, poi collega account.
8. La sincronizzazione Intervals rimane manuale; Dropbox e' solo lettura e verifica presenza file.

IMPORTANTE: Non perdere o ruotare SETTINGS_ENCRYPTION_KEY senza una procedura di migrazione. Non condividere l'accesso alla dashboard con utenti non autorizzati a gestire le credenziali.
