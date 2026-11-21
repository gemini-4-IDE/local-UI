# Antigravity IDE — Argon

Interfaccia web locale per agenti AI con inferenza Gemini su Vertex AI.

Gemini 4 Neon è selezionabile come `gemini-4-neon`, anche con una lista
`models` locale configurata prima di questo aggiornamento. Supporta Low,
Medium, High e XHigh nelle interfacce React e classica. La stima Neon usa
le tariffe standard Global del 19 novembre 2026, in USD per milione di token,
pari a 3,00 per l'input, 0,15 per l'input in cache e 15,00 per output e
ragionamento. Per le altre regioni il listino differisce.

Google indica che l'accesso Neon su Vertex AI è riservato a clienti enterprise
verificati nelle regioni supportate. L'abilitazione dipende dal progetto Cloud.
[Scheda Neon](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-neon)
e [prezzi Google Cloud](https://cloud.google.com/model-garden/pricing).

## Avvio su Windows

Usa Python 3.14 e Google Cloud CLI. Ti serve un progetto Google Cloud con
fatturazione e Vertex AI attivi e un account autorizzato a usare i modelli.
Apri PowerShell nella cartella del repository.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
gcloud auth application-default login
$env:GOOGLE_CLOUD_PROJECT = 'ID-DEL-TUO-PROGETTO'
.\.venv\Scripts\python.exe web_argon.py
```

Apri l'indirizzo locale stampato nel terminale. Se la porta 8000 è occupata, Argon ne usa un'altra.

Puoi anche salvare l'ID in `argon_config.json` con
`{"project": "ID-DEL-TUO-PROGETTO", "location": "global"}`. Git ignora questo
file locale. L'agente, la dettatura
e il contatore usano la stessa configurazione di progetto. Puoi scegliere il
modello per la dettatura con `$env:ARGON_TRANSCRIPTION_MODEL`.

## Repository e cronologia

```powershell
git clone https://github.com/OWNER/REPO.git C:\Dev\REPO
$env:ARGON_WORKSPACE = 'C:\Dev\REPO'
.\.venv\Scripts\python.exe web_argon.py
```

Per un repository già clonato, imposta direttamente il percorso della sua
cartella. L'agente usa quella cartella e scrive la cronologia in
`.ag_sessions` al suo interno. Per riprendere una cronologia esistente,
copia la tua cartella `.ag_sessions` nel workspace scelto prima dell'avvio.
Escludi `.ag_sessions/` dal controllo versione del repository.

I tool di lettura, creazione e modifica file dell'SDK sono limitati al
workspace. Il tool terminale può ancora eseguire comandi con i permessi
dell'utente Windows. Il codice inviato al modello e l'audio della dettatura
vengono elaborati da Google Cloud.

## Costi

Il monitoraggio della branch cost-tracking calcola input, cache, ragionamento
e output per risposta e sessione. Il pulsante dei costi nella UI React e il
riepilogo nella UI classica mostrano le stime fornite dal backend.
La conversione EUR usa il cambio indicativo USD/EUR di 0,92.

Le tariffe Neon corrispondono al listino standard Global del 19 novembre
2026. Le tariffe degli altri modelli sono quelle della branch cost-tracking.
Sconti, altre regioni e servizi aggiuntivi possono produrre differenze rispetto
alla fatturazione Google Cloud.

## Frontend

Il pulsante **Anteprime** apre il pannello laterale nelle interfacce React
e classica. **Video locali** elenca i render MP4, WebM e Ogg del workspace.
Il player supporta pausa, avanzamento e schermo intero. Dopo un nuovo render,
premi **Aggiorna**. I link a video e immagini della chat aprono lo stesso pannello.
**Stili Lemo-Opuscar** apre la galleria ufficiale online.

`frontend_dist/` contiene la build React che il server usa all'avvio.
Questa copia include la build già pronta. Lo ZIP di partenza conteneva la build
e la UI HTML separata, ma non il progetto React necessario a rigenerarla.

## Correzioni incluse

- Controllo dei percorsi statici, Host e Origin delle richieste locali.
- Gestione di una sola chat o modifica di sessione alla volta.
- Stop, disconnessione e salvataggio della risposta parziale.
- Errori del server mostrati dalla UI.
- Ultimo dato di consumo valido conservato su disco.
- Cronologia e nomi delle chat salvati con sostituzione atomica.
- Porta libera scelta automaticamente e allegati con nomi univoci.
- UI collegata all'handoff reale e inizializzata con cronologia vuota.
- Rimosso il comportamento che simulava una risposta quando il backend era assente.

Verificati sintassi Python/JavaScript, route HTTP, concorrenza, stop,
cronologia e cache crediti con risposte cloud simulate. Verificata nel browser
la UI quando la telemetria è assente. La verifica end-to-end con ADC,
inferenza Vertex AI e microfono resta da eseguire sul tuo account.
