<img src="extension/icons/128.png" width="72" alt="">

# Touch

**Usa Chrome con le mani, senza mouse né tastiera.**

Touch è un'estensione che guarda la tua mano con la webcam e la trasforma in un puntatore. Alzi l'indice e il cursore si muove, unisci pollice e indice e clicchi, sposti la mano aperta e torni alla pagina precedente. Con l'uso si adatta al tuo modo di fare i gesti.

Tutto avviene sul tuo computer: nessuna immagine viene salvata o inviata.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/gesti-scuro.png">
  <img src="docs/gesti-chiaro.png" alt="La pagina Gesti di Touch, con la mano che mostra come eseguire ogni gesto">
</picture>

## Che cosa puoi fare

- **Navigare:** cliccare, trascinare, scorrere, cambiare pagina e scheda.
- **Scrivere e cercare:** la tastiera a schermo compare da sola nei campi di testo.
- **Centrare i pulsanti:** il cursore si aggancia a link e pulsanti vicini.
- **Usare due mani:** una punta e clicca, l'altra scorre e dà i comandi.
- **Insegnare gesti tuoi** e scegliere quale comando eseguono.
- **Seguire movimenti rapidi**, con una webcam a 60 fotogrammi al secondo.

![La tastiera a schermo, con il cursore di Touch su un tasto](docs/tastiera.png)

## Installazione

Serve Chrome 119 o successivo. Non c'è nulla da compilare.

1. Scarica il progetto da **Code → Download ZIP** ed estrailo, oppure clonalo:
   ```bash
   git clone https://github.com/GiuseppeSodan0/Touch.git
   ```
2. Apri `chrome://extensions` e attiva **Modalità sviluppatore**.
3. Scegli **Carica estensione non pacchettizzata** e seleziona la cartella `extension`.
4. Nella pagina che si apre premi **Attiva Touch** e consenti la webcam.

Touch è spento a ogni avvio del browser. Per spegnerlo subito premi **Alt+Shift+G** (Option+Shift+G su Mac).

## Gesti

| Gesto | Azione |
|---|---|
| Indice esteso | Muove il cursore |
| Pollice e indice uniti e separati | Clicca |
| Pollice e indice uniti, poi mano spostata | Trascina o seleziona il testo |
| Due dita, sopra o sotto il punto di partenza | Scorre: più ti allontani, più è veloce |
| Mano aperta verso sinistra o destra | Pagina precedente o successiva |
| Tre dita verso sinistra o destra | Scheda precedente o successiva |
| Pugno tenuto per circa un secondo | Mette in pausa e riprende |

Prima di uno spostamento laterale tieni ferma la mano per un istante. Tutto il resto è nel pulsante **Menu**, al bordo della pagina.

## Per iniziare bene

- **Fai la calibrazione.** Dura meno di un minuto e regola Touch sulla tua mano. Tieni visibile solo quella che userai per puntare.
- **Mettiti con la luce davanti.** Con poca luce i movimenti veloci risultano mossi e la mano si perde.
- **Tieni a riposo fuori dall'inquadratura** la mano che non usi: chiusa può sembrare un pugno.

## Come impara

Touch riduce la mano a nove numeri, come la distensione delle dita e la distanza tra pollice e indice, e li confronta con un modello di ogni gesto. Quel modello si avvicina poco alla volta al tuo modo di muoverti, grazie a:

- calibrazione e gesti che gli insegni;
- le tue risposte a "Era quello che volevi?" e gli errori che segnali dal menu;
- i gesti che ripeti dopo un tentativo non riuscito, con un peso minore.

Un esempio su tre viene tenuto da parte come verifica: se una modifica peggiora il riconoscimento, viene scartata. In **Apprendimento** vedi che cosa è cambiato, e puoi tornare indietro, disattivarlo o cancellare tutto.

## Privacy

- Le immagini della webcam restano in memoria solo per il tempo di analizzarle.
- Vengono salvati soltanto numeri, impostazioni, nomi dei gesti e contatori, dentro Chrome.
- Il riconoscimento non può contattare server esterni: la Content Security Policy dell'estensione blocca anche le statistiche che la libreria MediaPipe prova a inviare. Un test lo verifica.
- Disattivando Touch la webcam viene rilasciata.

| Permesso | A che cosa serve |
|---|---|
| Accesso ai siti e `scripting` | Mostrare il cursore e cliccare nelle pagine, solo mentre Touch è attivo |
| `offscreen` | Tenere attivo il riconoscimento quando cambi scheda |
| `storage` | Ricordare profilo e impostazioni |
| `search` | Cercare con il tuo motore predefinito |

## Limiti

- Il cursore non funziona su `chrome://`, Chrome Web Store, visualizzatore PDF e finestre di sistema. I gesti per le schede sì.
- Alcuni siti ignorano i click generati da un'estensione. Selettori di file e schermo intero non si aprono.
- Editor complessi come Google Docs possono non rispondere.
- Se la webcam perde la mano per più di un quarto di secondo, il gesto non viene eseguito.
- Le prove automatiche usano foto e movimenti simulati: non misurano la precisione con persone reali.

## Sviluppo

JavaScript, HTML e CSS senza framework. Il riconoscimento della mano usa [MediaPipe Hand Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker), incluso nel progetto.

| File in `extension/` | Ruolo |
|---|---|
| `offscreen.js` | Webcam e riconoscimento della mano |
| `gestures.js` | Interpretazione dei gesti |
| `learning.js` | Profilo personale e verifica delle modifiche |
| `background.js` | Comandi sulle schede e salvataggio dei dati |
| `content.js` | Cursore, menu e tastiera nelle pagine |
| `hand.js` | Disegno della mano |
| `app.*`, `popup.*`, `start.*` | Impostazioni, popup e pagina di ricerca |

Per eseguire i test:

```bash
npm install
npx playwright install chromium
npm test
npm run test:e2e
```

## Licenza

Touch è distribuito con licenza [MIT](LICENSE).

Fanno eccezione i componenti di [MediaPipe](https://github.com/google-ai-edge/mediapipe), © The MediaPipe Authors, con licenza [Apache 2.0](extension/vendor/LICENSE): la libreria e il modello in `extension/vendor/`, e le foto di mani da cui derivano i file in `tests/fixtures/`.
