## Was ist ein Proxy-Host?

Ein Proxy-Host ist der eingehende Endpunkt für einen Webdienst, den Sie weiterleiten möchten.

Er bietet optionale SSL-Terminierung für Ihren Dienst, der möglicherweise keine integrierte SSL-Unterstützung hat.

Proxy-Hosts sind die häufigste Verwendung für den Nginx Proxy Manager.

## Status

Die Statusspalte zeigt, ob nginx den Host tatsächlich ausliefert:

- **Online**: Die Konfiguration ist aktiv.
- **Fehler**: nginx hat die Konfiguration dieses Hosts nicht angenommen. Meist ist er offline; in manchen Fällen läuft in nginx noch seine vorherige Konfiguration. Ein Klick auf den Status zeigt den Grund.
- **Deaktiviert**: Der Host wurde ausgeschaltet.
