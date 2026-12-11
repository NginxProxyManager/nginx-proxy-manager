## Ziurtagiriei buruzko laguntza

### HTTP bidez egiaztatutako ziurtagiria

Let's Encrypt-eko zerbitzariak zure domeinuetara HTTP bidez (ez HTTPS bidez) konektatzen saiatuko dira. Konektatzea lortzen badute, ziurtagiria emango dizute.

Metodo hau erabiltzeko, domeinuetarako _proxy-ostalari_ bat sortu behar duzu. Ostalariak HTTP bidez eskuragarri egon behar du, eta Nginx instalazio honetara zuzendu behar du. Ziurtagiria eskuratu ondoren, _proxy-ostalaria_ alda dezakezu HTTPS konexioetan ere ziurtagiri hori erabil dezan. Ziurtagiria berritu ahal izateko, ostalariak HTTP bidez eskuragarri jarraitu behar du.

Metodo honek _ez_ du domeinu-komodinik onartzen.

### DNS bidez egiaztatutako ziurtagiria

Metodo honek DNS hornitzaile baten plugina behar du. Hornitzaile horrek aldi baterako DNS erregistroak sortuko ditu zure domeinuan. Let's Encrypt-ek erregistro horiek kontsultatuko ditu domeinuaren jabea zarela egiaztatzeko. Egiaztapena ondo ateratzen bada, ziurtagiria emango dizu.

Mota honetako ziurtagiri bat eskatu aurretik ez duzu _proxy-ostalaririk_ sortu behar. Ez duzu ostalaria HTTP bidezko sarbiderako konfiguratu beharrik ere.

Metodo honek domeinu-komodinak _onartzen ditu_.

### Ziurtagiri pertsonalizatua

Erabili aukera hau zure ziurtagiri-emaileak emandako SSL ziurtagiria igotzeko.
