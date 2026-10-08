import { defaultViewerLabels } from '@observatory/map-viewer/labels';
import type { Locale } from '../i18n';

// Shared by the generic Data Viewer and the thematic views (layer and chart information panels).
export const addLayerLabels = {
  en: { ...defaultViewerLabels.addLayer, catalog: 'Open HIKET data catalog' },
  fi: { open: 'Lisää taso', title: 'Lisää taso', close: 'Sulje', catalog: 'Avaa HIKET-datakatalogi', catalogHint: 'Valitse katalogista datamuuttujia ja lisää ne tähän näkymään.',
      builtins: 'Valmiit tasot', compute: 'Laske tasoista', computeInputs: 'Lähtötasot', computePending: 'Vain yhtenevät ruudukot. Maski käyttää solujen keskipisteitä. Summa poistaa x/y-ulottuvuudet, ohittaa puuttuvat arvot ja säilyttää ajan. Ei pinta-alapainotusta.',
      operation: 'Laskutoimitus', mask: 'Geometriamaski', multiply: 'Alkioittainen kertolasku', sum: 'Spatiaalinen reduktio (summa)',
      area: 'Rasterisolun pinta-ala (m²)', areaHint: 'Pinta-ala WGS84-ellipsoidilla ilman maastokorjausta. Geometriamaskit säilyvät; lähteen puuttuvat arvot ohitetaan. Muut kuin paikkaulottuvuudet supistuvat pituuteen 1 ja laajenevat kertolaskussa.',
      convert: 'Yksikkömuunnos', fromUnit: 'Lähtöyksikkö (1)', toValue: 'Kohdearvo', toUnit: 'Kohdeyksikkö', conversionPreset: 'Valmis muunnos', customConversion: 'Oma',
      conversionHint: '1 lähtöyksikkö = kohdearvo kohdeyksikköä. Arvot kerrotaan positiivisella kertoimella. Lähtötason yksikön on vastattava lähtöyksikköä; ei automaattisia etuliite-, aika-, siirtymä- tai yhdistelmäyksikkömuunnoksia. Tukee rastereita ja paikan yli summattuja aikasarjoja.',
      rasterInput: 'Rasteritaso', secondInput: 'Toinen rasteritaso', geometryInput: 'Geometriataso', dependency: 'Poista ensin tästä riippuvat laskentatasot.',
      computeName: 'Laskettu taso', name: 'Tason nimi', add: 'Lisää' },
  sv: { open: 'Lägg till lager', title: 'Lägg till lager', close: 'Stäng', catalog: 'Öppna HIKETs datakatalog', catalogHint: 'Välj datavariabler i katalogen och lägg till dem i den här vyn.',
      builtins: 'Inbyggda lager', compute: 'Beräkna från lager', computeInputs: 'Indatalager', computePending: 'Endast matchande rutnät. Masken använder cellernas mittpunkter. Summan tar bort x/y, hoppar över saknade värden och behåller tid. Ingen areaviktning.',
      operation: 'Operation', mask: 'Geometrimask', multiply: 'Elementvis multiplikation', sum: 'Rumslig reduktion (summa)',
      area: 'Rastercellens area (m²)', areaHint: 'Ytarea på WGS84-ellipsoiden utan terrängkorrigering. Geometrimasker behålls; saknade källvärden ignoreras. Icke-rumsliga dimensioner får längd 1 och expanderas vid multiplikation.',
      convert: 'Enhetsomvandling', fromUnit: 'Från enhet (1)', toValue: 'Till värde', toUnit: 'Till enhet', conversionPreset: 'Förinställd omvandling', customConversion: 'Egen',
      conversionHint: '1 från-enhet = till-värde till-enhet. Värden multipliceras med den positiva faktorn. Indataenheten måste matcha från-enheten; ingen automatisk prefix-, tids-, offset- eller sammansatt enhetsomvandling. Stöder raster och rumsligt summerade tidsserier.',
      rasterInput: 'Rasterlager', secondInput: 'Andra rasterlagret', geometryInput: 'Geometrilager', dependency: 'Ta bort beroende beräkningslager först.',
      computeName: 'Beräknat lager', name: 'Lagrets namn', add: 'Lägg till' },
} satisfies Record<Locale, typeof defaultViewerLabels.addLayer>;
export const layerInfoLabels = {
  en: defaultViewerLabels.layerInfo,
  fi: { open: 'Tason tiedot', title: 'Tason tiedot', sources: 'Alkuperäiset lähteet ja oikeudet',
    providers: 'Tiedontarjoajat', providerRoles: { producer: 'Tuottaja', licensor: 'Lisenssinantaja', processor: 'Käsittelijä', host: 'Ylläpitäjä' },
    keepListed: 'Näytä taso luettelossa katselutilassa myös piilotettuna',
    hideFootprint: 'Piilota rajauslaatikko / geometria',
    hideLabel: 'Piilota kartan nimiteksti',
    moreRights: 'Lisää oikeustietoja', unit: 'Yksikön korvaus', automaticUnit: 'Automaattinen', unitHint: 'Muuttaa vain yksikkötietoa; lukuarvoja ei muunneta. Jätä tyhjäksi, jos yksikkö lasketaan automaattisesti.',
    metadataHint: 'Lähteiden ilmoittamat tiedot, ei yhdistetty lisenssi tai käyttölupa.', missing: 'Oikeustietoja ei ole ilmoitettu.', noLicense: 'Lisenssiä ei ole ilmoitettu.',
    catalog: 'Näytä STAC-katalogissa', document: 'Lähdedokumentti', computation: 'Laskenta', save: 'Ota muutokset käyttöön', close: 'Sulje', loading: 'Ladataan lähteen tietoja...', invalid: 'Valitse kelvolliset lähtötasot.' },
  sv: { open: 'Lagerinformation', title: 'Lagerinformation', sources: 'Ursprungliga källor och rättigheter',
    providers: 'Dataleverantörer', providerRoles: { producer: 'Producent', licensor: 'Licensgivare', processor: 'Bearbetare', host: 'Värd' },
    keepListed: 'Visa lagret i listan i visningsläge även när det är dolt',
    hideFootprint: 'Dölj begränsningsruta / geometri',
    hideLabel: 'Dölj kartetikett',
    moreRights: 'Fler rättighetsuppgifter', unit: 'Ersätt enhet', automaticUnit: 'Automatisk', unitHint: 'Ändrar endast enhetsmetadata; numeriska värden konverteras inte. Lämna tomt för automatisk beräkning.',
    metadataHint: 'Uppgifter från varje källa, inte en gemensam licens eller ett tillstånd att återanvända.', missing: 'Inga rättighetsuppgifter har angetts.', noLicense: 'Ingen licens har angetts.',
    catalog: 'Visa i STAC-katalogen', document: 'Källdokument', computation: 'Beräkning', save: 'Tillämpa ändringar', close: 'Stäng', loading: 'Läser källinformation...', invalid: 'Välj giltiga indatalager.' },
} satisfies Record<Locale, typeof defaultViewerLabels.layerInfo>;
