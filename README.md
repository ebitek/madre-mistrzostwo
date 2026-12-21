# Mądre Mistrzostwo walk – opis działania (wersja 0.3.1)

Dodatek do Margonem (nowy interfejs) instalowany przez Tampermonkey. W Tampermonkeyu jest tylko mały skrypt
`madre-mistrzostwo.user.js`, który dołącza główny kod `madre-mistrzostwo.js` z tego repozytorium (przypięty do wersji).

## Instalacja

1. Zainstaluj w przeglądarce rozszerzenie **Tampermonkey**.
2. Otwórz https://raw.githubusercontent.com/ebitek/madre-mistrzostwo/main/madre-mistrzostwo.user.js – Tampermonkey zaproponuje instalację.
3. Jeśli masz starą kopię dodatku wklejoną ręcznie, usuń ją w panelu Tampermonkeya (zostaw jedną).
4. Odśwież grę.

Aktualizacje przychodzą same (Tampermonkey sprawdza `@updateURL`). Każda wersja kodu jest przypięta do tagu,
więc nic nie zmienia się w grze bez nowej wersji skryptu.

## Idea

Zwykłe Mistrzostwo walk wykonuje akcje zawsze w tej samej kolejności. Tu układa się **bloki z warunkami**
(np. „lecz się, gdy życie spadnie poniżej 40%”), a postać w każdej swojej turze wybiera **pierwszy pasujący blok od góry**.

Blok jest pomijany, gdy:
- jego warunki nie są spełnione,
- umiejętność się odnawia (pole `cooldowns` wojownika > 0),
- brakuje energii lub many (koszt z paska walki, z uwzględnieniem podwójnego kosztu),
- umiejętności nie ma na pasku walki (lista `skills` pakietu walki),
- gra zgłasza niespełnione wymagania (np. broń) – lista `skills_disabled`,
- umiejętność wymaga zwarcia, a przeciwnik jest dalej (bit `attr & 2`),
- umiejętność działa tylko na sojusznika, a w walce nie ma żywego sojusznika,
- serwer odrzucił ją już w tej turze (po 2 odrzuceniach – do końca walki).

Gdy nic nie pasuje: **zwykły atak**, a gdy przeciwnik jest poza zasięgiem – **krok do przodu**
(dokładnie ta sama reguła, której używa klient gry, gdy kończy się czas tury: łowca/tropiciel z łukiem i kołczanem
oraz mag z różdżką atakują z dystansu).

## Warunki

Warunki łączy się przez **ORAZ** / **LUB** (wybór w nagłówku bloku). **Grupa warunków** ma własne ORAZ/LUB,
więc da się zapisać: *lecz się, gdy życie < 40% LUB (życie < 60% ORAZ przeciwnik > 60%)*.
Blok bez warunków jest zawsze spełniony; pusta grupa też.

| Typ | Parametry | Skąd dane |
|---|---|---|
| Zawsze, gdy gotowa | – | Blok odpala za każdym razem, gdy umiejętność jest gotowa: minęło odnowienie, starcza energii/many i jest na pasku. To samo robi blok bez warunków. |
| Życie / energia / mana | Ja/Przeciwnik; Życie (%), Energia, Mana, Punkty kombinacji, Pancerz (%); porównanie; liczba | `hpp`, `energy`, `mana`, `combo`, `ac.cur` wojownika. Pancerz (%) = obecny / najwyższy widziany w tej walce. |
| Efekt na postaci | Ja/Przeciwnik; ma / nie ma; Głęboka rana, Zranienie, Krytyczna głęboka rana, Zatrucie, Podpalenie, Spowolnienie, Przyspieszenie, Odmrożenie, Porażenie | pole bitowe `buffs` (te same 9 ikon, które gra pokazuje nad postacią) |
| Odnowienie umiejętności | moja umiejętność; odnawia się / jest gotowa | `cooldowns` mojego wojownika. Np. „Cios, gdy Podwójny dech się odnawia”. |
| Ostatnia akcja | Ja/Przeciwnik; była / nie była; Zwykły atak, Krok, Dowolna umiejętność, konkretna umiejętność (ja) albo „Umiejętność o nazwie…” (przeciwnik) | log walki z serwera |
| Użyta w tej walce | Ja/Przeciwnik; akcja; razy; porównanie; liczba | log walki od początku walki. Np. „użyta = 0 razy” = tylko raz na walkę. |
| Kolejna tura z rzędu | tak / nie | moja druga (lub dalsza) tura bez ruchu przeciwnika pomiędzy (szybkość, klątwa/ogłuszenie przeciwnika) |
| Ilu w drużynie ma efekt | efekt; porównanie; liczba osób | ja + żywi sojusznicy; np. „Klątwę ma ≥ 1 osoba” |
| Drużyna użyła umiejętności | nazwa (np. Podwójny dech); w ostatnich N turach; porównanie; liczba razy | log walki: użycia przez mnie i sojuszników. „Tura” liczy się moimi akcjami: N = 1 to wszystko od mojej poprzedniej akcji, N = 3 – od mojej trzeciej akcji wstecz. Np. „Podwójny dech w ostatnich 3 turach < 2 razy”. |
| Liczba żywych postaci | Przeciwnicy / Moja drużyna (ze mną); porównanie; liczba | `hpp > 0` |

W warunkach **Życie / energia / mana** i **Efekt na postaci** zamiast „Ja / Przeciwnik” można wybrać sojuszników:
**Najsłabszy sojusznik** (najniższe życie %), **Dowolny sojusznik**, **Sojusznik profesji…** (wojownik, paladyn,
tancerz ostrzy, mag, łowca, tropiciel – warunek spełnia dowolny żywy sojusznik tej profesji).
Na liście efektów jest też **Klątwa**: gra nie wysyła jej w polu `buffs`, więc dodatek śledzi ją z logu walki
(`+legbon_curse`, `+mcurse` = klątwa nałożona na cel ataku) do najbliższej tury przeklętej postaci.

Od wersji 0.2.0 nie da się dodać warunków: dystans, numer tury, parzystość tury, energia (%), mana (%), pancerz (liczba). Bloki zapisane wcześniej z tymi warunkami dalej działają i są oznaczone „(wycofany)”. Dystansu nie ustawia się w blokach, bo krok wykonuje się sam, gdy umiejętność lub atak nie sięga przeciwnika.

Gdy wartość jest niedostępna (np. energia potwora – serwer jej nie wysyła), warunek na zasobie jest **niespełniony**.

## Gdzie się ustawia

Okno umiejętności → przy Mistrzostwie walk **Edytuj**. Nad edytorem pojawiają się zakładki **Klasyczne** (oryginalna
lista gry) i **Inteligentne** (bloki). Na dole: **Powrót** (zamyka edytor), **Używaj: Inteligentne / Klasyczne**
oraz oryginalny przycisk resetu punktów. „Ustawienia dodatku” (zwijane): Przejmuj walki z Berserkiem (domyślnie wł.),
opóźnienie ruchu (domyślnie 350 ms), dziennik walk, eksport dziennika, kopiuj / wklej bloki.

Bloki zapisują się w `localStorage` przeglądarki osobno dla: **świat + postać + zestaw umiejętności**
(klucz `madreMistrzostwo:cfg:<świat>:<id postaci>:<id zestawu>`). Paladyn i mag nie wchodzą sobie w drogę,
a każdy zestaw (1–9) ma własne bloki. Dopóki zestaw nie ma żadnego bloku, domyślnie używa „Klasyczne”;
dodanie pierwszego bloku przełącza go na „Inteligentne”.

## Kiedy bloki prowadzą walkę

Tylko gdy dla bieżącego zestawu wybrano **Inteligentne**. Walki **1 na 1** zawsze, a **grupowe**, gdy włączona jest opcja
„Przejmuj walki grupowe” (domyślnie wł.). Bloki wybierają ruch tylko za moją postać.

1. **PPM na przeciwniku** (oraz skrót „Szybka walka z potworem”): klient wysyła `fight&a=attack&id=…&ff=1`.
   Dodatek usuwa `&ff=1`, więc walka rusza jako turowa, i od pierwszej tury prowadzą ją bloki.
2. **Przycisk „Szybka walka” w oknie walki / klawisz F** (`fight&a=f&enabled=1`): zamiast włączać szybką walkę serwera,
   dodatek przejmuje walkę. **Ponowne kliknięcie oddaje turę graczowi.** Ten sam przełącznik jest na pasku
   „Mądre mistrzostwo: WŁ./WYŁ.” nad oknem walki (pokazuje też ostatnią decyzję; dymek – pominięte bloki).
3. **Berserk** (opcja „Przejmuj walki z Berserkiem”): walka, która zaczęła się bez kliknięcia gracza, z potworem,
   z włączoną po stronie serwera szybką walką → dodatek wyłącza szybką walkę serwera (`fight&a=f&enabled=0`) i gra blokami.

Gracz cały czas może sam klikać akcje. Przy wyłączonej opcji walk grupowych walka grupowa idzie zwykłą Szybką walką.

**Cel w walce grupowej:** przeciwnik zaznaczony w oknie walki; gdy nie ma zaznaczenia albo nie żyje – najbliższy żywy
(przy równej odległości ten z najmniejszym życiem). Umiejętności na sojusznika idą na sojusznika z najniższym życiem.
Warunki „Przeciwnik” dotyczą tego celu.

Każdy ruch to dokładnie ten sam rozkaz, który wysyła klient: `fight&a=strike&id=CEL`, `fight&a=move`,
`fight&a=spell&s=ID&id=CEL` (cel: siebie dla umiejętności na siebie, najsłabszy sojusznik dla umiejętności na sojusznika, wybrany przeciwnik dla pozostałych).
Jeśli serwer nie odpowie na ruch w 2,5 s, dodatek uznaje go za odrzucony i wybiera następny blok w tej samej turze.

## Dziennik walk

Przy włączonej opcji każda walka trafia do `localStorage` (`madreMistrzostwo:battleLog`, ostatnie 60; od 0.3.1 także pełny log serwera `raw`, dane startowe wszystkich wojowników `warriors` i statystyki postaci `heroStats`; zapisywane są też walki bez Mądrego Mistrzostwa):
przeciwnik, zestaw, wynik, a dla każdej mojej tury: numer, tura z rzędu, dystans, który blok wygrał, akcja,
pominięte bloki z powodem, oraz migawka zasobów i statusów obu stron. „Eksport dziennika” zapisuje to jako JSON.

## Założenia do potwierdzenia w grze

Wszystko poza poniższym jest wzięte wprost z kodu klienta gry (wersja `main.min.CbZruYO9.js` z 17.12.2026).

1. **Berserk** – walka z Berserka przychodzi jako walka z włączoną szybką walką (`fast > 0`) bez kliknięcia gracza.
   Jeśli serwer rozgrywa ją od razu w całości (tryb `auto`), nie da się jej przejąć.
2. **Rozpoznawanie akcji z logu**: wpis z `skillId`/`tspell`/`prepare` = umiejętność, `step` = krok,
   obrażenia/unik/blok/parowanie bez umiejętności = zwykły atak. Przy nietypowych umiejętnościach może się mylić.
3. **Umiejętności tylko z dystansu** – w kodzie klienta nie ma takiej flagi; serwer je odrzuci, a dodatek po 2,5 s
   przejdzie do następnego bloku.
4. **Tura z rzędu** liczy się od ostatniego wykonawcy widocznego w logu; tura przeciwnika bez wpisu (np. ogłuszenie)
   liczy się jak moja kolejna tura z rzędu.
5. **Klątwa** – wpis `+legbon_curse` / `+mcurse` traktowany jest jako klątwa na celu ataku; znika po turze przeklętej postaci.
6. **Walki grupowe** – efekty sojuszników są czytane z tych samych pól co moje (`buffs` każdej postaci, log walki).

## Test

`test/harness.html` – symulator klienta (atrapa `Engine` i serwera) do sprawdzenia logiki i wyglądu bez gry.
Uruchomienie: `python -m http.server 8791` i otwarcie
`http://127.0.0.1:8791/test/harness.html`. Sprawdzone: przejęcie PPM, krok gdy daleko, leczenie z grupą LUB/ORAZ,
„nie powtarzaj tej samej umiejętności”, walka grupowa (cel, klątwa na sojuszniku danej profesji, liczenie Podwójnych dechów drużyny), Berserk, przełączanie w oknie walki,
odrzucona umiejętność, zapis bloków, zakładki i powrót do edytora gry.
