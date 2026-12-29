# Konto + Abgleich einschalten

Damit haben Laptop und Handy dieselben Daten. Pro Konto ist immer nur ein Gerät angemeldet, das zuletzt angemeldete gewinnt. Einmalig etwa 10 Minuten.

## 1. Server anlegen
1. Auf https://supabase.com kostenlos registrieren, dann **New project**.
2. Region: **Central EU (Frankfurt)**. Datenbank-Passwort sicher aufheben.

## 2. Datenbank einrichten
Links **SQL Editor** öffnen, den ganzen Inhalt von [`supabase/schema.sql`](supabase/schema.sql) einfügen, **Run**.

## 3. Anmeldung einstellen
Unter **Authentication**:
- **URL Configuration**: Bei *Site URL* und bei *Redirect URLs* `https://ahmad271223.github.io/stundenzettel/` eintragen.
- **Passwörter**: Mindestlänge auf 8 stellen.
- **E-Mails**: Ohne eigenen Mailserver (SMTP) schickt Supabase nur an Mitglieder deines Supabase-Teams, und nur sehr wenige pro Stunde.
  - *Nur du nutzt die App:* Konto mit derselben E-Mail anlegen, die du bei Supabase benutzt. Danach unter **Sign In / Providers** neue Registrierungen ausschalten, sonst kann sich jeder mit dem Link ein Konto auf deinem Server anlegen.
  - *Auch andere nutzen die App:* eigenen SMTP-Anbieter eintragen. Sonst kommen Bestätigung und „Passwort vergessen“ nicht an.

## 4. App verbinden
Unter **Project Settings → API Keys** den **Publishable key** (`sb_publishable_…`) kopieren, dazu die **Project URL** (`https://….supabase.co`). Beides in `assets/cloud-config.js` eintragen und `tools/release.sh` ausführen, damit installierte Apps das Update laden.

**Niemals** den *secret* oder *service_role* Schlüssel eintragen. Der Publishable key darf öffentlich sein, die Daten schützt die Datenbank selbst.

## Gut zu wissen
- Wird das andere Gerät offline benutzt, merkt es die Abmeldung erst, wenn es wieder Internet hat. Seine Einträge bleiben erhalten und kommen dazu, sobald man sich dort wieder anmeldet.
- Wurde derselbe Eintrag auf beiden Geräten geändert, gilt die neuere Änderung.
- Werden auf zwei Geräten offline Rechnungen erstellt, kann eine Nummer doppelt vergeben werden. Die App warnt dann im Konto-Fenster.
- Kostenlose Supabase-Projekte werden bei längerer Nichtbenutzung pausiert. Die Daten am Gerät bleiben, das Projekt lässt sich im Dashboard wieder starten.
- Mit Konto liegen Kundendaten auf einem Server. Vor dem Einschalten Datenschutz, AGB und die Startseite in `website/` anpassen (dort steht: Daten nur auf dem Gerät, kein Konto) und den Auftragsverarbeitungsvertrag (DPA) mit Supabase abschließen.
