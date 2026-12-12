export const POLISH_MONTHS_GENITIVE: Record<number, string> = {
  0: 'stycznia', 1: 'lutego', 2: 'marca', 3: 'kwietnia',
  4: 'maja', 5: 'czerwca', 6: 'lipca', 7: 'sierpnia',
  8: 'września', 9: 'października', 10: 'listopada', 11: 'grudnia',
};

export const POLISH_MONTHS_NOMINATIVE: Record<number, string> = {
  0: 'styczeń', 1: 'luty', 2: 'marzec', 3: 'kwiecień',
  4: 'maj', 5: 'czerwiec', 6: 'lipiec', 7: 'sierpień',
  8: 'wrzesień', 9: 'październik', 10: 'listopad', 11: 'grudzień',
};

export interface SeasonalContext {
  season: string;
  tourismPhase: string;
  upcomingEvents: string[];
  weatherContext: string;
  guestBehavior: string;
  businessPriority: string;
  planningHorizon: string;
}

export function formatPolishDate(date: Date): string {
  return `${date.getDate()} ${POLISH_MONTHS_GENITIVE[date.getMonth()]} ${date.getFullYear()}`;
}

export function formatIsoDate(date: Date): string {
  return date.toISOString().split('T')[0];
}

export function getSeasonalContext(date: Date): SeasonalContext {
  const month = date.getMonth(); // 0-indexed
  const day = date.getDate();

  if (month === 0) {
    if (day <= 6) {
      return {
        season: 'zima — szczyt świąteczno-noworoczny',
        tourismPhase: 'Wysokie obłożenie: Nowy Rok, Trzech Króli, start ferii',
        upcomingEvents: ['Trzech Króli', 'Pierwsza tura ferii zimowych', 'Puchar Świata w skokach w Zakopanem'],
        weatherContext: 'Mróz i śnieg w górach, krótkie dni, pełne otwarcie stoków',
        guestBehavior: 'Rezerwacje last-minute na ferie, rodziny z dziećmi, narciarze szukający sprawdzonej logistyki',
        businessPriority: 'Sprawna obsługa wysokiego obłożenia, upselling pobytów i zbieranie opinii',
        planningHorizon: 'Ferie zimowe (styczeń–luty) i pierwsze zapytania o Wielkanoc',
      };
    }
    return {
      season: 'zima — ferie zimowe',
      tourismPhase: 'Rotacja turnusów feryjnych według województw',
      upcomingEvents: ['Kolejne tury ferii zimowych', 'Walentynki (14 lutego)'],
      weatherContext: 'Stabilna zima w górach, coraz dłuższy dzień',
      guestBehavior: 'Rodziny na tygodniowych turnusach, pary planujące weekend walentynkowy',
      businessPriority: 'Domykanie luk między turnusami (pobyty 2–3-dniowe), pakiety walentynkowe',
      planningHorizon: 'Druga połowa ferii, Walentynki i przedwiośnie',
    };
  }

  if (month === 1) {
    return {
      season: 'zima — druga połowa ferii',
      tourismPhase: 'Walentynki, końcówka ferii, przejście w marcowy spadek ruchu',
      upcomingEvents: ['Walentynki (14 lutego)', 'Tłusty Czwartek / ostatki', 'Koniec ferii zimowych'],
      weatherContext: 'Śnieg na stokach i wyższych partiach, w dolinach częstsze odwilże',
      guestBehavior: 'Pary na romantyczne weekendy, ostatnie turnusy narciarskie, pierwsze planowanie Wielkanocy i majówki',
      businessPriority: 'Przygotowanie ofert wiosennych i kampanii pod majówkę zanim zacznie się marcowa luka',
      planningHorizon: 'Marzec poza sezonem, Wielkanoc i majówka',
    };
  }

  if (month === 2) {
    return {
      season: 'przedwiośnie — niski sezon',
      tourismPhase: 'Niskie obłożenie w tygodniu, ruch skupiony na weekendach i rezerwacjach wielkanocnych',
      upcomingEvents: ['Początek wiosny', 'Wielkanoc (marzec/kwiecień)', 'Okres krokusów w Tatrach (przełom marca/kwietnia)'],
      weatherContext: 'Zmienna aura: błoto w dolinach, śnieg i lód w wyższych partiach gór',
      guestBehavior: 'Szukanie ciszy, krótkie weekendy, aktywne rezerwowanie Wielkanocy i majówki',
      businessPriority: 'Porządki na stronie, aktualizacja cenników na sezon letni, pakiety midweek i workation',
      planningHorizon: 'Wielkanoc, majówka i wczesna sprzedaż lata',
    };
  }

  if (month === 3) {
    return {
      season: 'wiosna — rozruch sezonu',
      tourismPhase: 'Wielkanoc, kwitnienie krokusów, szczyt rezerwacji na majówkę',
      upcomingEvents: ['Wielkanoc', 'Majówka (1–3 maja)', 'Start sezonu rowerowego i spływów'],
      weatherContext: '10–18°C w dolinach, w wyższych górach nadal zalegają płaty śniegu',
      guestBehavior: 'Rodziny planujące majówkę, turyści piesi i rowerzyści wracający na szlaki',
      businessPriority: 'Domknięcie sprzedaży majówki i Bożego Ciała, aktualizacja galerii wiosenno-letnich',
      planningHorizon: 'Majówka, Boże Ciało i wakacje lipiec–sierpień',
    };
  }

  if (month === 4) {
    return {
      season: 'wiosna — majówka i przedsezon letni',
      tourismPhase: 'Wysoki ruch na majówkę i weekendy, intensywne planowanie wakacji',
      upcomingEvents: ['Majówka (1–3 maja)', 'Boże Ciało (maj/czerwiec)', 'Dzień Dziecka'],
      weatherContext: '15–24°C, długie dni, bujna zieleń, coraz lepsze warunki na szlakach',
      guestBehavior: 'Długie weekendy, wyjazdy par i rodzin, porównywanie ofert na lipiec i sierpień',
      businessPriority: 'Konwersja zapytań wakacyjnych na rezerwacje bezpośrednie bez prowizji',
      planningHorizon: 'Boże Ciało i sezon wakacyjny',
    };
  }

  if (month === 5) {
    return {
      season: 'wczesne lato — start wakacji',
      tourismPhase: 'Boże Ciało, weekendy czerwcowe i rozpoczęcie wakacji szkolnych',
      upcomingEvents: ['Boże Ciało', 'Start wakacji szkolnych (koniec czerwca)', 'Początek imprez plenerowych w górach'],
      weatherContext: '20–28°C, długie dni, możliwe popołudniowe burze w górach',
      guestBehavior: 'Pary i seniorzy przed wakacjami, rodziny szukające terminów na lipiec i sierpień',
      businessPriority: 'Zapełnienie lipca i sierpnia, jasna komunikacja minimalnej długości pobytu i zaliczek',
      planningHorizon: 'Lipiec, sierpień i wczesna jesień',
    };
  }

  if (month === 6) {
    return {
      season: 'lato — szczyt wakacji',
      tourismPhase: 'Wysokie obłożenie rodzinne, pobyty tygodniowe',
      upcomingEvents: ['Wakacje szkolne', 'Letnie festiwale regionalne i biegi górskie'],
      weatherContext: 'Upały 25–33°C w dolinach, popołudniowe burze na graniach',
      guestBehavior: 'Rodziny z dziećmi, grupy znajomych, szukanie atrakcji na upał i na deszcz',
      businessPriority: 'Automatyzacja obsługi gości, ograniczenie ręcznych telefonów, zbieranie opinii po wyjeździe',
      planningHorizon: 'Sierpień (w tym długi weekend 15.08) i wrzesień',
    };
  }

  if (month === 7) {
    return {
      season: 'lato — druga połowa wakacji',
      tourismPhase: 'Długi weekend sierpniowy (15.08), ostatnie turnusy wakacyjne',
      upcomingEvents: ['Długi weekend 15 sierpnia', 'Powrót do szkoły (1 września)', 'Festiwale folkloru i dożynki'],
      weatherContext: 'Ciepłe dni, chłodniejsze poranki, stabilna widoczność w górach',
      guestBehavior: 'Last-minute wakacyjne, pary planujące spokojny wrzesień bez tłumów',
      businessPriority: 'Sprzedaż września i października (pary, seniorzy, workation), domknięcie sezonu letniego',
      planningHorizon: 'Złota jesień (wrzesień–październik) i wczesne oferty świąteczno-sylwestrowe',
    };
  }

  if (month === 8) {
    return {
      season: 'wczesna jesień — złota jesień w górach',
      tourismPhase: 'Mniejszy ruch rodzinny, silny segment par, piechurów, rowerzystów i pracy zdalnej',
      upcomingEvents: ['Złota jesień na szlakach', 'Sezon grzybowy', 'Światowy Dzień Turystyki (27 września)'],
      weatherContext: '12–22°C, suche słoneczne dni, kolorowe lasy, mniejsze tłumy',
      guestBehavior: 'Pobyty 2–4-dniowe, pary, workation, grzybobranie, fotografowie górscy',
      businessPriority: 'Pakiety jesienne midweek, publikacja cenników na Święta, Sylwestra i ferie',
      planningHorizon: 'Październik, długi weekend 11 listopada, Sylwester',
    };
  }

  if (month === 9) {
    return {
      season: 'jesień — październik w górach',
      tourismPhase: 'Ruch weekendowy, intensywne wyszukiwanie ofert na 11 listopada, Święta i Sylwestra',
      upcomingEvents: ['Długi weekend 11 listopada', 'Pierwsze przymrozki w wyższych partiach'],
      weatherContext: '5–15°C, mgły poranne, kolorowe buki, krótszy dzień',
      guestBehavior: 'Planowanie długiego weekendu listopadowego, Bożego Narodzenia i Sylwestra',
      businessPriority: 'Sprzedaż pakietów świąteczno-sylwestrowych, uporządkowanie SEO i strony przed zimą',
      planningHorizon: 'Listopad (11.11), Boże Narodzenie, Sylwester, ferie zimowe',
    };
  }

  if (month === 10) {
    return {
      season: 'późna jesień — przedsezon zimowy',
      tourismPhase: 'Długi weekend 11 listopada, poza tym niski ruch bieżący i wysoka intensywność rezerwacji na zimę',
      upcomingEvents: ['11 listopada (długi weekend)', 'Rozruch pierwszych stacji narciarskich', 'Rezerwacje świąteczno-sylwestrowe'],
      weatherContext: '0–8°C, mgły, przymrozki i pierwsze opady śniegu w górach',
      guestBehavior: 'Rezerwowanie Sylwestra i ferii zimowych, szukanie domków z kominkiem, sauną lub balią',
      businessPriority: 'Konfiguracja cenników zimowych, synchronizacja kalendarzy przed szczytem, budowa ruchu bezpośredniego',
      planningHorizon: 'Grudzień (Święta, Sylwester) i ferie zimowe styczeń–luty',
    };
  }

  return {
    season: 'zima — grudzień, Święta i Sylwester',
    tourismPhase: 'Jarmarki, przedświąteczne weekendy, szczyt świąteczno-sylwestrowy oraz rezerwacje na ferie',
    upcomingEvents: ['Jarmarki bożonarodzeniowe', 'Boże Narodzenie (24–26 grudnia)', 'Sylwester i Nowy Rok', 'Start ferii zimowych w styczniu'],
    weatherContext: 'Zimowe warunki w górach, śnieg na stokach, krótkie dni, temperatury ok. -6 do +2°C',
    guestBehavior: 'Rodziny szukające ostatnich wolnych miejsc na Święta/ferie, narciarze, goście planujący styczeń i luty',
    businessPriority: 'Zapełnienie ferii zimowych (styczeń–luty) z własnej strony, sprawne zarządzanie zaliczkami i check-in',
    planningHorizon: 'Ferie zimowe styczeń–luty oraz wczesne zapytania na Walentynki',
  };
}
