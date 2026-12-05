# Changelog

**Deutsch** · [English](CHANGELOG.md)

Alle wichtigen Änderungen an diesem Projekt stehen hier. Das Format orientiert sich an [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), die Versionen folgen [Semantic Versioning](https://semver.org/lang/de/).

## [1.0.5] – 2026-11-29

### Behoben
- In der Konsole erschienen immer wieder Zeilen „Average time per tick …“. Die Antwort auf `tick query` ist eine mehrzeilige Nachricht, nur die erste Zeile trägt einen Zeitstempel, die übrigen wurden nicht erkannt und nicht ausgeblendet.
- **Mods und Plugins, die nicht über das Panel installiert wurden** (selbst hochgeladen oder Teil eines übernommenen Servers), werden jetzt erkannt: über die Prüfsumme bei Modrinth, bei anderen Dateien über die Kennung in der Jar-Datei. Die Suche zeigt sie als „installiert“, die Update-Prüfung erfasst sie, und „Installieren“ ersetzt die vorhandene Datei, statt „gibt es schon“ zu melden.
- Das Verknüpfen eines Minecraft-Namens („Mein Konto“, Benutzerverwaltung) meldete immer „Mojang gerade nicht erreichbar“, weil nach der Aufteilung in Module die Kennung der Anfrage fehlte.
- Das Speichern der `server.properties` im Panel schlug mit „propsCacheT is not defined“ fehl.
- Die Fortschrittsanzeige des Server-Uploads blieb nach der Übertragung bei 0 % stehen.
- **Große Uploads brachen nach fünf Minuten ab** (zum Beispiel bei 66 % eines 2,3-GB-Backups): Node.js beendet eine Anfrage standardmäßig nach 300 Sekunden. Das Panel setzt dieses Limit für das Empfangen jetzt außer Kraft (`MCPANEL_REQUEST_TIMEOUT_MS` stellt es wieder ein).
- Die Kachel „System-RAM“ zeigte unter Linux fast „voll“, weil der Datei-Cache als belegt zählte. Sie nutzt jetzt den wirklich verfügbaren Speicher (`MemAvailable`, wie die Spalte „available“ bei `free -h`).
- Die Konsole füllte sich alle 30 Sekunden mit „Unknown or incomplete command“ und „tps<--[HERE]“, wenn der Server kein `tps` kennt (zum Beispiel Fabric mit neuem Minecraft). Neuere Versionen schreiben Befehlsantworten mit dem Vorsatz „System chat:“ ins Log, das hat die Erkennung nicht verstanden. Jetzt schaltet das Panel auf `tick query` um und blendet die Antworten aus. Wird das Format gar nicht erkannt, fragt es nach drei Versuchen nicht mehr nach.

### Hinzugefügt
- **Live-Karte:** Neue Seite „Live-Karte“ mit der ganzen Welt als Karte und den Spielern in Echtzeit. Das Panel installiert BlueMap mit einem Klick (Modrinth), fragt die einmalige Erlaubnis für den Download der Minecraft-Texturen ab und zeigt die Karte im Panel an. Sie wird über das Panel (`/map/`) nur an angemeldete Benutzer ausgeliefert, der Karten-Port muss also nicht geöffnet werden. Ein schon installiertes Dynmap wird ebenfalls erkannt. `MCPANEL_MAP_PORT` ändert den Port der Karten-Software (BlueMap 8100, Dynmap 8123).
- „Made by Sasa“ auf der Anmeldeseite und im Seitenmenü, verlinkt auf sasa-dev.de.
- **Server hochladen („First Upload“):** Auf der Seite „Installation“ lädst du einen kompletten Server als `.zip`, `.tar.gz` oder `.tgz` hoch. Das Panel prüft das Archiv (keine unsicheren Pfade oder Symlinks), entpackt es im Hintergrund, nimmt einen einzelnen Wurzelordner automatisch als Server-Ordner, erkennt Start-Datei, Software und Version und fragt, ob es sie übernehmen soll. Ein vorhandener Server-Ordner bleibt als `server.before-import` erhalten.

### Geändert
- **Spielerseite:** Die vier Listen (Online, Whitelist, Operatoren, Gebannt) stehen jetzt in einem 2×2-Raster statt in drei schmalen Spalten; auf kleinen Bildschirmen stehen sie untereinander.
- **Schnellere, fortsetzbare Uploads:** „Backup hochladen“ und „Server hochladen“ teilen die Datei in 16-MB-Blöcke und senden vier gleichzeitig. Fehlgeschlagene Blöcke werden automatisch wiederholt, ein unterbrochener Upload macht beim erneuten Auswählen derselben Datei dort weiter. Die anschließende Prüfung läuft im Hintergrund und zeigt eine Prozentzahl (beim Server-Upload auch das Entpacken). Schneller wird es, wenn eine einzelne Verbindung der Engpass ist (z. B. Cloudflare oder weite Strecke); die Leitung selbst bleibt die Grenze.
- **Große Backups:** Das Wiederherstellen läuft jetzt im Hintergrund auf dem Server. Die Seite zeigt eine Fortschrittsanzeige mit Laufzeit und fragt den Stand ab, statt eine einzige lange Anfrage offen zu halten, die bei mehreren GB gern abriss („Failed to fetch“). Man kann das Fenster schließen oder die Seite neu laden, der Stand bleibt sichtbar. Die Inhaltsliste großer Archive wird ebenfalls im Hintergrund gelesen. Währenddessen sind Backups und Serverstart gesperrt.
- **Backups anderer Panels** (zum Beispiel mit UUID-Namen, bei denen die Dateien direkt im Archiv liegen statt in einem Ordner `server`) lassen sich hochladen und ganz oder teilweise wiederherstellen. Fremde Archive werden vorher auf unsichere Pfade und Symlinks geprüft; der alte Stand bleibt als `server.before-restore` erhalten.
- Der Upload von Backups ist nach dem Hochladen schneller: Das Panel prüft das Archiv in einem Durchgang statt in drei und benennt die Datei um, statt sie zu kopieren. Außerdem scheitert die Prüfung nicht mehr bei Archiven mit extrem vielen Dateien.
- Fehler beim Hochladen eines Backups bleiben jetzt als roter Hinweis stehen, bis du sie schließt, statt nach wenigen Sekunden zu verschwinden. Bei Verbindungsabbrüchen und zu großen Dateien (Webserver-Limit) steht ein Hinweis zur Ursache.

## [1.0.4] – 2026-11-29

### Hinzugefügt
- **Backups hochladen:** Auf der Backup-Seite gibt es den Knopf „Backup hochladen“ (`.tar.gz`/`.tgz`, mit Fortschritt). Das Archiv wird geprüft (gültig, keine unsicheren Pfade oder Symlinks) und erscheint als `upload-…` in der Liste; es lässt sich wie jedes Backup wiederherstellen. Nur mit dem Recht „Backups herunterladen, löschen und wiederherstellen“.

### Geändert
- Das Docker-Image enthält jetzt Java 25 (statt 21), weil Minecraft 26.x es verlangt. Für ältere Versionen lässt sich per Build-Argument ein anderes Java wählen. Die Anleitung nennt, welche Minecraft-Version welches Java braucht.

## [1.0.3] – 2026-11-24

### Hinzugefügt
- **Benachrichtigungs-Zentrale:** Neben dem Changelog-Knopf sitzt eine Glocke mit Zähler. Sie zeigt die Meldungen, die du im Panel bekommen hast, auch wenn du gerade nicht angemeldet warst (Absturz, Backup, Server online …). Mit „Alle gelesen“ und „Leeren“, gespeichert in `notifications.json` (je Benutzer die letzten 100).

### Geändert
- Unten in der Seitenleiste steht eine Profilkarte mit Avatar, Name und Rolle. Ein Klick öffnet ein kleines Menü mit „Mein Konto“, dem Wechsel zwischen hellem und dunklem Design und „Abmelden“.
- Bei niedrigen Fenstern scrollt nur noch das Menü der Seitenleiste; das Profil bleibt unten immer sichtbar.

## [1.0.2] – 2026-11-23

### Hinzugefügt
- `CHANGELOG`, `SECURITY` und `CONTRIBUTING` gibt es jetzt auch auf Englisch (Standard) und Deutsch (`*.de.md`). Die Changelog-Seite im Panel zeigt die Sprache der Oberfläche.
- Der Changelog hat oben rechts einen Knopf mit der Versionsnummer.
- Screenshots für beide Sprachen (`docs/screenshots/de/` und `en/`).

### Geändert
- Die Sprache wird nur noch unter „Mein Konto → Sprache“ umgestellt (und auf der Anmeldeseite). Der Umschalter in der Kopfleiste ist entfallen; die Kopfleiste zeigt Changelog-Knopf und Status in einheitlichen Kapseln.
- Der Menüpunkt „Changelog“ in der Seitenleiste ist entfallen, die Seite erreichst du über den Knopf oben rechts.
- Die englischen Oberflächentexte wurden Seite für Seite durchgesehen und ergänzt.
- `.claude/` (lokale Werkzeug-Einstellungen) steht jetzt in der `.gitignore`.

## [1.0.1] – 2026-11-23

### Hinzugefügt
- Die Dokumentation ist jetzt zweisprachig: `README.md` und `INSTALLATION.md` sind englisch (Standard auf GitHub), die deutschen Fassungen heißen `README.de.md` und `INSTALLATION.de.md`.
- **Spielerstatistik rückwirkend:** Neue Ansicht „Alle Spieler & Statistik“ mit Spielzeit, Toden und Mob-Kills (aus den Statistikdateien der Welt, also auch für die Zeit vor dem Panel), zuletzt gesehen, erstem Besuch und Beitritten (aus Logs und Spielerdaten, dazu eine Merkdatei `playerlog.json`). Ein Klick auf einen Spieler zeigt Details und den **Ban-Verlauf** mit Begründung, aus aktuellen Bans, Logs und dem Panel-Protokoll.
- **Vorhandenen Server einbinden:** Auf der Seite „Installation“ erkennt „Server-Ordner prüfen“ Start-Datei, Server-Software und Minecraft-Version (auch Forge und NeoForge über die Argumentdatei) und übernimmt sie auf Wunsch.
- Die Laufzeit steht neben „Läuft“ in der Statusanzeige (Sekunden immer zweistellig). Mods lassen sich nach „läuft auf dem Server“ oder „nur Client“ filtern, jeder Treffer hat einen Knopf „Bei Modrinth öffnen“. Die Spielerauswahl in den Logs zeigt Avatare.
- **Direktnachrichten (DM)** in Discord: Mit einem Bot-Token (Panel → Benachrichtigungen) kann jeder Benutzer unter „Mein Konto“ wählen, Hinweise privat zu bekommen, inklusive Test-Nachricht. Der Token wird nie angezeigt.
- Sprachumschalter als Feld „DE | EN“ (auf der Anmeldeseite und unter „Mein Konto“). Der Menüpunkt „Logs“ steht jetzt in der Gruppe „Server“.
- **Logs-Seite:** alle Logdateien (aktuell, gepackt, Absturzberichte) lesen und durchsuchen, mit Filtern nach Spieler, Art, Ebene und Datum, Hervorhebung der Treffer und Download. Neues Recht „Server-Logs durchsuchen“ (Moderatoren haben es).
- **Mein Konto** als eigene Seite: Minecraft-Account, Discord-ID (mit Passwort), Passwort, 2FA, „Überall abmelden“ und **persönliche Benachrichtigungen** (Hinweis im Panel, Browser-Mitteilung, je Ereignis wählbar).
- **Panel-Seite überarbeitet:** Bereiche als Reiter (Server, Automatik & Backups, Benachrichtigungen, Anmeldung), Kurzbeschreibungen und eine Markierung bei ungespeicherten Änderungen.
- **Zwei-Faktor-Anmeldung** (TOTP, RFC 6238) mit Authenticator-App, QR-Code und acht Wiederherstellungscodes. Admins können sie für Benutzer zurücksetzen. Die Anmeldung per Discord bleibt ohne zweiten Faktor.
- **Mods und Plugins** über Modrinth suchen und mit einem Klick installieren (inklusive Pflicht-Abhängigkeiten, SHA-512-Prüfung, Update-Prüfung, Entfernen). Neue Seite `/mods`.
- **TPS und MSPT** im Dashboard (Paper-Familie über `tps`/`mspt`, Vanilla und Fabric über `tick query`). Die Laufzeit steht jetzt im Kopf der Karte, der System-RAM bei der RAM-Kachel.
- Die **Spielerliste** wird alle 90 Sekunden mit `list` abgeglichen, damit niemand fehlt oder hängen bleibt. Die Antworten der automatischen Abfragen erscheinen nicht in der Konsole.
- **Discord-Benachrichtigungen** per Webhook (online, gestoppt, Absturz, Backup, Lag, Spieler kommen und gehen) mit Testknopf.
- Backups: **Speicherplatz-Prüfung** vor dem Sichern, **Prüfung des Archivs** danach (defekte Backups werden verworfen), Anzeige des freien Speichers, Schaltfläche zum erneuten Prüfen und **optionale Kopie** in einen anderen Ordner oder per rsync/SSH auf einen anderen Rechner.
- Dateimanager: **Upload mit Fortschritt** und **Drag & Drop**, **Mehrfachauswahl** (löschen, als `.tar.gz` laden), **Archive entpacken** (`.zip`, `.tar.gz`, `.tgz`, `.tar`; unsichere Archive mit Pfaden nach außen oder Symlinks werden abgelehnt) und Filter.
- **Deutsch und Englisch** (Schalter oben rechts und auf der Anmeldeseite).
- **Docker:** `Dockerfile` und `docker-compose.yml` (Panel und Java 21 in einem Image). **`install.sh`** richtet das Panel als systemd-Dienst ein.
- **Automatische Tests** (`npm test`, rund 50 Tests) und eine CI-Stufe, die sie ausführt, dazu ein Docker-Build.
- Umgebungsvariablen `MCPANEL_DATA` (Datenordner), `MCPANEL_TRUST_PROXY`, `MCPANEL_COOKIE_SECURE`, `DISCORD_WEBHOOK_URL`.
- **Eigene Rollen mit einzelnen Rechten** (elf Rechte, zum Beispiel Server steuern, Dateien, Einstellungen, Protokoll). Admins legen Rollen an, ändern und löschen sie und weisen sie Benutzern zu. Wer Benutzer verwalten darf, kann nur Rollen vergeben und Benutzer bearbeiten, deren Rechte er selbst hat.

### Geändert
- Der Quelltext ist in Module aufgeteilt (`lib/` und `routes/`); das Verhalten bleibt gleich. Die Aufteilung ist durch die neuen Tests abgesichert.
- **Sicherheit:** Das Sitzungs-Cookie bekommt bei HTTPS das `Secure`-Flag. Die Anmelde-Sperre zählt je echter Besucher-Adresse (`X-Forwarded-For`, nur von vertrauenswürdigen Proxys, Standard `loopback`) statt je Proxy-Adresse. Die Redirect-URI für Discord folgt demselben Schutz.
- Beim Lesen einer fehlenden Datei meldet der Dateimanager „nicht gefunden“ (404) statt eines Serverfehlers.
- Menü, Seiten und Schaltflächen richten sich nach den einzelnen Rechten statt nach drei Stufen.
- Backups: Neben dem Intervall gibt es jetzt **feste Uhrzeiten** (zum Beispiel täglich 04:00).
- Backups: Ordner und Dateien lassen sich vom Backup **ausschließen** (Standard: `logs`, `crash-reports`, `cache`).
- Wiederherstellen: Es lässt sich **alles** oder eine **Auswahl** von Ordnern und Dateien zurückspielen. Der bisherige Stand der gewählten Einträge bleibt in `server.before-restore`; bei einem Fehler wird automatisch zurückgerollt.
- Ein geplanter Neustart wartet, bis ein laufendes Backup fertig ist.

## [1.0.0] – 2026-11-23

Erste veröffentlichte Version.

### Hinzugefügt
- Dashboard mit Status, Spielerköpfen, CPU- und RAM-Kurven, Live-Konsole mit Filter und Suche, Befehle senden, Start/Stop/Neustart/Kill.
- Installation von Paper, Purpur, Folia, Fabric, Forge, NeoForge und Vanilla.
- `server.properties` als gruppierte Liste mit Schaltern und Erklärungen.
- Dateimanager mit Texteditor, Upload und Download.
- Spielerverwaltung (Whitelist, OP, Kick, Ban) mit Mojang-Prüfung; Erkennung von Bedrock-Spielern (Geyser/Floodgate), Whitelist über `/fwhitelist`.
- Backups: manuell und automatisch, Download und Wiederherstellung.
- Automatik: Neustart nach Absturz, geplanter täglicher Neustart mit Chat-Warnung, Backup-Zeitplan.
- Benutzer mit Rollen (Admin, Moderator, Betrachter), geschütztem Hauptbenutzer, Minecraft-Avatar und Discord-Login.
- Protokoll aller Aktionen für Admins (ohne IP-Adressen).
- Helles und dunkles Design, einklappbares Seitenmenü, mobile Ansicht.
- Dev-Modus mit simuliertem Minecraft-Server (`npm run dev`).
- Anleitung für die Installation auf einem Linux-Server (`INSTALLATION.de.md`).

[1.0.5]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.5
[1.0.4]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.4
[1.0.3]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.3
[1.0.2]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.2
[1.0.1]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.1
[1.0.0]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.0
