/**
 * New Dawn — Globally Balanced Canonical City Baker (Chunk 1)
 *
 * Combines:
 *   1. Baked 800x400 hex grid & 171 countries / 847 parent districts (world_hexes.bin.gz, world_meta.json.gz)
 *   2. Natural Earth 50m populated places (canonical English metro names & metro populations)
 *   3. GeoNames cities15000.txt (~32k global cities, excluding PPLX boroughs/suburbs)
 *
 * Produces a clean, globally balanced data/world_places.json.gz (sweet spot between strategic/clean
 * and HOI4/rich):
 *   - All 171 sovereign country capitals locked (k = 1), zero fake microstate capitals
 *   - 2-ring coastal land snapping (fixes peninsula metros like Mumbai, Istanbul, San Francisco)
 *   - 4-stage priority: Capitals -> Global Major Metros (reserving district slots) -> District Anchors -> Quota Fill
 *   - Country-scoped strategic city boosts (ISO:Name) & clean English exonym normalization
 *
 * Usage: node data_pipeline/bake_places.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MAP_W, TOTAL_HEXES, TERRAIN } from '../src/core/constants.js';
import { latLonToHex, buildNeighborTable } from '../src/core/hexMath.js';
import { unpackWorldHexes } from '../src/core/binaryCodec.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(__dirname, 'raw');
const DATA_DIR = path.join(ROOT, 'data');

// Canonical English / modern name normalizations applied to both Natural Earth & GeoNames
const NAME_FIXUPS = new Map([
  // Ukraine & Eastern Europe
  ['Kiev', 'Kyiv'],
  ['Lvov', 'Lviv'],
  ['Odessa', 'Odesa'],
  ['Dnepropetrovsk', 'Dnipro'],
  ['Dnipropetrovsk', 'Dnipro'],
  ['Zaporozhye', 'Zaporizhzhia'],
  ['Zaporizhia', 'Zaporizhzhia'],
  ['Krivoy Rog', 'Kryvyi Rih'],
  ['Nikolayev', 'Mykolaiv'],
  ['Mykolayiv', 'Mykolaiv'],
  ['Vinnitsa', 'Vinnytsia'],
  ['Vinnytsya', 'Vinnytsia'],
  ['Chernigov', 'Chernihiv'],
  ['Kharkov', 'Kharkiv'],
  ['Kishinev', 'Chisinau'],
  ['Homyel\'', 'Gomel'],
  ['Viciebsk', 'Vitebsk'],
  ['Mahiliou', 'Mogilev'],
  ['Paernu', 'Parnu'],
  ['Warszawa', 'Warsaw'],
  ['Praha', 'Prague'],
  ['Bucuresti', 'Bucharest'],
  ['Beograd', 'Belgrade'],
  ['Sofiya', 'Sofia'],
  ['Athinai', 'Athens'],
  ['Salonika', 'Thessaloniki'],
  ['Irakleion', 'Heraklion'],
  ['Patra', 'Patras'],
  ['Larisa', 'Larissa'],

  // Germany, Austria, Switzerland, Benelux, Nordics, UK
  ['Koeln', 'Cologne'],
  ['Koln', 'Cologne'],
  ['Muenchen', 'Munich'],
  ['Munchen', 'Munich'],
  ['Duesseldorf', 'Dusseldorf'],
  ['Nuernberg', 'Nuremberg'],
  ['Nurnberg', 'Nuremberg'],
  ['Hannover', 'Hanover'],
  ['Frankfurt am Main', 'Frankfurt'],
  ['Freiburg im Breisgau', 'Freiburg'],
  ['Saarbruecken', 'Saarbrucken'],
  ['Luebeck', 'Lubeck'],
  ['Wuerzburg', 'Wurzburg'],
  ['Muenster', 'Munster'],
  ['Goettingen', 'Gottingen'],
  ['Wien', 'Vienna'],
  ['Zuerich', 'Zurich'],
  ['Genf', 'Geneva'],
  ['Geneve', 'Geneva'],
  ['Bruxelles', 'Brussels'],
  ['Antwerpen', 'Antwerp'],
  ['Gent', 'Ghent'],
  ['Brugge', 'Bruges'],
  ['Luik', 'Liege'],
  ['Den Haag', 'The Hague'],
  ['\'s-Gravenhage', 'The Hague'],
  ['Kobenhavn', 'Copenhagen'],
  ['Arhus', 'Aarhus'],
  ['Goeteborg', 'Gothenburg'],
  ['Goteborg', 'Gothenburg'],
  ['Malmoe', 'Malmo'],
  ['Linkoeping', 'Linkoping'],
  ['Joenkoeping', 'Jonkoping'],
  ['OErebro', 'Orebro'],
  ['OEstersund', 'Ostersund'],
  ['OErnskoeldsvik', 'Ornskoldsvik'],
  ['Gaevle', 'Gavle'],
  ['Jyvaeskylae', 'Jyvaskyla'],
  ['Newcastle upon Tyne', 'Newcastle'],

  // Western & Southern Europe
  ['Sevilla', 'Seville'],
  ['La Coruna', 'A Coruna'],
  ['Palma de Mallorca', 'Palma'],
  ['Las Palmas de Gran Canaria', 'Las Palmas'],
  ['Lisboa', 'Lisbon'],
  ['Roma', 'Rome'],
  ['Milano', 'Milan'],
  ['Napoli', 'Naples'],
  ['Torino', 'Turin'],
  ['Firenze', 'Florence'],
  ['Venezia', 'Venice'],
  ['Genova', 'Genoa'],
  ['Siracusa', 'Syracuse'],
  ['Padova', 'Padua'],

  // Russia & Central Asia
  ['Moskva', 'Moscow'],
  ['Sankt-Peterburg', 'St. Petersburg'],
  ['Saint Petersburg', 'St. Petersburg'],
  ['Nizhniy Novgorod', 'Nizhny Novgorod'],
  ['Rostov-na-Donu', 'Rostov-on-Don'],
  ['Rostov', 'Rostov-on-Don'],
  ['Naberezhnyye Chelny', 'Naberezhnye Chelny'],
  ['Ekaterinburg', 'Yekaterinburg'],
  ['Archangel', 'Arkhangelsk'],
  ['Naltchik', 'Nalchik'],
  ['Sevastapol', 'Sevastopol'],
  ['Ulan Ude', 'Ulan-Ude'],
  ['Yuzhno Sakhalinsk', 'Yuzhno-Sakhalinsk'],
  ['Petropavlovsk-Kamchatsky', 'Petropavlovsk'],
  ['Petropavlovsk Kamchatskiy', 'Petropavlovsk'],
  ['Velikiy Novgorod', 'Veliky Novgorod'],
  ['Nur-Sultan', 'Astana'],
  ['Alma-Ata', 'Almaty'],
  ['Qaraghandy', 'Karaganda'],
  ['Qyzylorda', 'Kyzylorda'],
  ['Toshkent', 'Tashkent'],

  // East, South & Southeast Asia
  ['Shenyeng', 'Shenyang'],
  ['Peking', 'Beijing'],
  ['Canton', 'Guangzhou'],
  ['Chungking', 'Chongqing'],
  ['Sian', 'Xi\'an'],
  ['Xian', 'Xi\'an'],
  ['Urümqi', 'Urumqi'],
  ['Shache', 'Kashgar'],
  ['Bombay', 'Mumbai'],
  ['Calcutta', 'Kolkata'],
  ['Madras', 'Chennai'],
  ['Bangalore', 'Bengaluru'],
  ['Poona', 'Pune'],
  ['Cochin', 'Kochi'],
  ['Trivandrum', 'Thiruvananthapuram'],
  ['Vishakhapatnam', 'Visakhapatnam'],
  ['Jullundur', 'Jalandhar'],
  ['Nasik', 'Nashik'],
  ['Sholapur', 'Solapur'],
  ['Bhubaneshwar', 'Bhubaneswar'],
  ['Dacca', 'Dhaka'],
  ['Rangoon', 'Yangon'],
  ['Saigon', 'Ho Chi Minh City'],
  ['Ha Noi', 'Hanoi'],
  ['Haiphong', 'Hai Phong'],
  ['Bandjarmasin', 'Banjarmasin'],
  ['Jambi City', 'Jambi'],
  ['Pusan', 'Busan'],
  ['Taegu', 'Daegu'],
  ['Kwangju', 'Gwangju'],
  ['Taejon', 'Daejeon'],
  ['Jeju City', 'Jeju'],
  ['Ulan Bator', 'Ulaanbaatar'],

  // Middle East & Africa
  ['Al Qahirah', 'Cairo'],
  ['Al Iskandariyah', 'Alexandria'],
  ['Bur Said', 'Port Said'],
  ['El Giza', 'Giza'],
  ['Ad Dar al Bayda', 'Casablanca'],
  ['Alger', 'Algiers'],
  ['Tarabulus', 'Tripoli'],
  ['Misratah', 'Misrata'],
  ['Dimashq', 'Damascus'],
  ['Halab', 'Aleppo'],
  ['Bayrut', 'Beirut'],
  ['Al Basrah', 'Basra'],
  ['Al Mawsil', 'Mosul'],
  ['Ar Riyad', 'Riyadh'],
  ['Jiddah', 'Jeddah'],
  ['Makkah', 'Mecca'],
  ['Al Madinah', 'Medina'],
  ['Bandar-e-Abbas', 'Bandar Abbas'],
  ['Orumiyeh', 'Urmia'],
  ['Adan', 'Aden'],
  ['Masqat', 'Muscat'],
  ['Kuwait', 'Kuwait City'],
  ['Tel Aviv-Yafo', 'Tel Aviv'],
  ['Addis Abeba', 'Addis Ababa'],
  ['Muqdisho', 'Mogadishu'],
  ['Al Kharjah', 'Kharga'],

  // Americas
  ['Ciudad de Mexico', 'Mexico City'],
  ['Acapulco de Juarez', 'Acapulco'],
  ['Heroica Puebla de Zaragoza', 'Puebla'],
  ['Santiago de Queretaro', 'Queretaro'],
  ['Xalapa de Enriquez', 'Xalapa'],
  ['San Carlos de Bariloche', 'Bariloche'],
  ['Puerto Francisco de Orellana', 'Coca'],
  ['Quebec', 'Quebec City'],
  ['Greater Sudbury', 'Sudbury'],
  ['New York City', 'New York'],
  ['City of New York', 'New York'],
]);

// Countries where GeoNames ASCII encodes umlauts as oe/ae/ue (never apply globally to avoid Phoenix -> Phonix!)
const UMLAUT_ASCII_ISOS = new Set(['DEU', 'AUT', 'CHE', 'SWE', 'FIN', 'NOR', 'DNK']);

// Microstate enclaves merged into surrounding countries in Chunk 1
const EXCLUDED_MICROSTATES = new Set([
  'Monaco', 'Vaduz', 'San Marino', 'Andorra', 'Andorra la Vella', 'Vatican City', 'Gibraltar',
]);

// Intentional sovereign/dependency territory mappings used in Chunk 1 (mirrors bake_political.py)
const TERRITORY_PARENT_ISO3 = new Map([
  ['GRL', 'DNK'], ['FRO', 'DNK'],
  ['PRI', 'USA'], ['GUM', 'USA'], ['VIR', 'USA'], ['ASM', 'USA'], ['MNP', 'USA'],
  ['FLK', 'GBR'], ['SGS', 'GBR'], ['BMU', 'GBR'], ['CYM', 'GBR'], ['VGB', 'GBR'],
  ['TCA', 'GBR'], ['SHN', 'GBR'], ['MSR', 'GBR'], ['AIA', 'GBR'], ['GIB', 'GBR'],
  ['IMN', 'GBR'], ['JEY', 'GBR'], ['GGY', 'GBR'],
  ['NCL', 'FRA'], ['PYF', 'FRA'], ['SPM', 'FRA'], ['WLF', 'FRA'], ['ATF', 'FRA'],
  ['BLM', 'FRA'], ['MAF', 'FRA'], ['MTQ', 'FRA'], ['GLP', 'FRA'], ['REU', 'FRA'], ['GUF', 'FRA'], ['MYT', 'FRA'],
  ['ABW', 'NLD'], ['CUW', 'NLD'], ['SXM', 'NLD'],
  ['HKG', 'CHN'], ['MAC', 'CHN'],
  ['COK', 'NZL'], ['NIU', 'NZL'],
  ['NFK', 'AUS'], ['HMD', 'AUS'],
  ['ALA', 'FIN'], ['CYN', 'CYP'], ['GMB', 'SEN'], ['SAH', 'MAR'], ['ESH', 'MAR'],
  ['PSX', 'ISR'], ['PSE', 'ISR'], ['SGP', 'MYS'], ['SSD', 'SDS'], ['XKX', 'KOS'],
]);

const TERRITORY_PARENT_ISO2 = new Map([
  ['GL', 'DNK'], ['FO', 'DNK'],
  ['PR', 'USA'], ['GU', 'USA'], ['VI', 'USA'], ['AS', 'USA'], ['MP', 'USA'],
  ['FK', 'GBR'], ['BM', 'GBR'], ['KY', 'GBR'], ['VG', 'GBR'], ['IM', 'GBR'], ['JE', 'GBR'], ['GG', 'GBR'],
  ['NC', 'FRA'], ['PF', 'FRA'], ['PM', 'FRA'], ['WF', 'FRA'], ['MQ', 'FRA'], ['GP', 'FRA'], ['RE', 'FRA'], ['GF', 'FRA'], ['YT', 'FRA'],
  ['AW', 'NLD'], ['CW', 'NLD'], ['SX', 'NLD'],
  ['HK', 'CHN'], ['MO', 'CHN'],
  ['AX', 'FIN'], ['GM', 'SEN'], ['EH', 'MAR'], ['PS', 'ISR'], ['SG', 'MYS'],
  ['SS', 'SDS'], ['XK', 'KOS'], ['TW', 'TWN'], ['FR', 'FRA'], ['NO', 'NOR'],
]);

// Administrative capitals intentionally placed near a larger commercial city (do not snap onto neighbor!)
const PINNED_CAPITALS = new Set(['Belmopan', 'Jerusalem', 'Canberra', 'Ottawa', 'Dodoma', 'Abuja', 'Islamabad', 'Brasilia']);

// Known metro suburbs / satellite districts in GeoNames that should not displace primary cities
const BLOCKED_SUBURB_NAMES = new Set([
  'Esenyurt', 'Bagcilar', 'Umraniye', 'Pendik', 'Bahcelievler', 'Sultangazi', 'Esenler', 'Kucukcekmece',
  'Kagithane', 'Avcilar', 'Basaksehir', 'Sancaktepe', 'Maltepe', 'Kartal', 'Kadikoy', 'Uskudar', 'Beylikduzu',
  'Marne La Vallee', 'Marne-la-Vallee', 'Boulogne-Billancourt', 'Saint-Denis', 'Argenteuil', 'Montreuil',
  'Nanterre', 'Creteil', 'Vitry-sur-Seine', 'Aulnay-sous-Bois', 'Asnieres-sur-Seine', 'Colombes',
  'Borough of Queens', 'Brooklyn', 'Manhattan', 'The Bronx', 'Staten Island',
  'Ecatepec', 'Nezahualcoyotl', 'Naucalpan', 'Tlalnepantla', 'Chimalhuacan', 'Iztapalapa', 'Gustavo Adolfo Madero',
  'Guarulhos', 'Sao Goncalo', 'Duque de Caxias', 'Nova Iguacu', 'Sao Bernardo do Campo', 'Santo Andre', 'Osasco',
  'Jaboatao dos Guararapes', 'Contagem', 'Ananindeua', 'Aparecida de Goiania', 'Canoas', 'Caucaia', 'Vila Velha', 'Serra',
  'Pimpri-Chinchwad', 'Kalyan', 'Vasai-Virar', 'Navi Mumbai', 'Thane', 'Haora', 'Howrah', 'Ghaziabad',
  'Faridabad', 'Noida', 'Gurugram', 'Gurgaon', 'Pimpri', 'Mira Bhayandar', 'Bhiwandi', 'Ulhasnagar',
  'Bekasi', 'Depok', 'Tangerang', 'South Tangerang', 'Tangerang Selatan', 'Cimahi', 'Sidoarjo',
  'Quezon City', 'Caloocan', 'Taguig', 'Pasig', 'Antipolo', 'Paranaque', 'Las Pinas', 'Makati', 'Valenzuela', 'Muntinlupa',
  'Goyang-si', 'Yongin', 'Seongnam-si', 'Bucheon-si', 'Ansan-si', 'Anyang-si', 'Namyangju', 'Hwaseong-si',
  'Kawasaki', 'Saitama', 'Chiba', 'Sakai', 'Funabashi', 'Kawaguchi', 'Hachioji', 'Higashiosaka', 'Matsudo', 'Nishinomiya',
  'Shubra El-Kheima', 'Shubra al Khaymah', 'Helwan', '6th of October City',
  'Soweto', 'Tembisa', 'Benoni', 'Boksburg', 'Roodepoort', 'Centurion', 'Midrand',
  'Mississauga', 'Brampton', 'Markham', 'Vaughan', 'Laval', 'Longueuil', 'Surrey', 'Burnaby',
  'Omdurman', 'Khartoum North', 'Bahri', 'Pikine', 'Guediawaye', 'Rufisque', 'El Alto', 'Callao',
  'Zapopan', 'Tlaquepaque', 'Tonala', 'Guadalupe', 'Apodaca', 'San Nicolas de los Garza', 'Matola', 'Chitungwiza',
  'Korangi', 'Malir', 'Shahdra', 'Sadr City', 'Karaj', 'Eslamshahr', 'Qods', 'Malard',
  'Tongzhou', 'Daxing', 'Changping', 'Shunyi', 'Jiading', 'Pudong', 'Minhang', 'Songjiang', 'Baoan', 'Longgang',
  'Mytishchi', 'Balashikha', 'Khimki', 'Podolsk', 'Korolev', 'Lyubertsy', 'Odintsovo',
  'Sutton', 'Croydon', 'Ilford', 'Brixton', 'Islington', 'Westminster', 'Wolverhampton', 'Dudley', 'Salford', 'Poole',
  'L\'Hospitalet de Llobregat', 'Badalona', 'Mostoles', 'Alcala de Henares', 'Fuenlabrada', 'Leganes', 'Getafe',
  'Sesto San Giovanni', 'Monza', 'Giugliano in Campania',
  'Spandau', 'Charlottenburg', 'Neukoelln', 'Altona', 'Harburg', 'Offenbach', 'Fuerth', 'Oberhausen',
  'Gelsenkirchen', 'Bochum', 'Bottrop', 'Herne', 'Muelheim', 'Solingen', 'Leverkusen', 'Neuss', 'Bergisch Gladbach',
  'Ba GJon', 'Budta',
]);

// Metro population floors for capitals where GIS datasets report tiny municipal cores
const CAPITAL_METRO_FLOOR = new Map([
  ['New Delhi', 24_000_000],
  ['Washington, D.C.', 5_600_000],
  ['Beijing', 21_500_000],
  ['Tokyo', 37_000_000],
  ['Paris', 11_100_000],
  ['London', 9_600_000],
  ['Berlin', 4_600_000],
  ['Madrid', 6_700_000],
  ['Rome', 4_300_000],
  ['Moscow', 13_000_000],
  ['Cairo', 21_000_000],
  ['Seoul', 25_000_000],
  ['Jakarta', 31_000_000],
  ['Manila', 14_500_000],
  ['Mexico City', 22_000_000],
  ['Buenos Aires', 15_400_000],
  ['Bangkok', 11_000_000],
  ['Tehran', 9_400_000],
  ['Baghdad', 7_700_000],
  ['Riyadh', 7_600_000],
  ['Ankara', 5_400_000],
  ['Kyiv', 3_400_000],
  ['Warsaw', 2_700_000],
  ['Athens', 3_100_000],
  ['Lisbon', 2_900_000],
  ['Brussels', 2_100_000],
  ['Amsterdam', 1_500_000],
  ['Vienna', 2_200_000],
  ['Prague', 1_600_000],
  ['Budapest', 2_100_000],
  ['Bucharest', 2_200_000],
  ['Stockholm', 1_700_000],
  ['Copenhagen', 1_400_000],
  ['Oslo', 1_100_000],
  ['Helsinki', 1_300_000],
  ['Dublin', 1_400_000],
  ['Ottawa', 1_450_000],
  ['Brasilia', 4_700_000],
  ['Canberra', 480_000],
  ['Islamabad', 1_400_000],
  ['Abuja', 3_600_000],
  ['Astana', 1_350_000],
  ['Taipei', 7_000_000],
  ['Hanoi', 5_200_000],
  ['Singapore', 5_900_000],
  ['Bern', 430_000],
  ['Jerusalem', 1_000_000],
]);

// Country-scoped strategic/iconic cities (ISO -> list of canonical city names)
// Scoping by ISO prevents namesakes like Boston (UK), Portland (AUS), or Belfast (ZAF) from getting boosted!
const STRATEGIC_BY_ISO = {
  DEU: ['Hamburg', 'Frankfurt', 'Cologne', 'Munich', 'Stuttgart', 'Dortmund', 'Hanover', 'Nuremberg', 'Dresden', 'Bremen', 'Leipzig', 'Rostock', 'Freiburg'],
  FRA: ['Lyon', 'Marseille', 'Lille', 'Toulouse', 'Bordeaux', 'Strasbourg', 'Nantes', 'Nice', 'Montpellier', 'Rennes', 'Clermont-Ferrand', 'Dijon', 'Brest'],
  GBR: ['Birmingham', 'Manchester', 'Glasgow', 'Edinburgh', 'Belfast', 'Cardiff', 'Bristol', 'Newcastle', 'Leeds', 'Liverpool', 'Aberdeen', 'Plymouth', 'Norwich'],
  ITA: ['Milan', 'Naples', 'Turin', 'Florence', 'Venice', 'Bologna', 'Genoa', 'Palermo', 'Bari', 'Cagliari', 'Catania'],
  ESP: ['Barcelona', 'Valencia', 'Seville', 'Bilbao', 'Zaragoza', 'Malaga', 'A Coruna', 'Palma', 'Las Palmas', 'Murcia', 'Valladolid'],
  POL: ['Krakow', 'Wroclaw', 'Gdansk', 'Poznan', 'Lodz', 'Szczecin', 'Lublin', 'Bialystok', 'Katowice', 'Rzeszow'],
  UKR: ['Kharkiv', 'Odesa', 'Dnipro', 'Lviv', 'Zaporizhzhia', 'Donetsk', 'Mykolaiv', 'Vinnytsia', 'Poltava', 'Chernihiv', 'Luhansk'],
  TUR: ['Istanbul', 'Izmir', 'Bursa', 'Antalya', 'Adana', 'Gaziantep', 'Konya', 'Diyarbakir', 'Samsun', 'Trabzon', 'Erzurum', 'Kayseri', 'Eskisehir', 'Van'],
  NLD: ['Rotterdam', 'Eindhoven', 'Groningen'],
  BEL: ['Antwerp', 'Liege', 'Ghent'],
  CHE: ['Zurich', 'Geneva', 'Basel'],
  AUT: ['Graz', 'Innsbruck', 'Salzburg', 'Linz'],
  CZE: ['Brno', 'Ostrava', 'Pilsen'],
  PRT: ['Porto', 'Coimbra', 'Faro', 'Funchal'],
  GRC: ['Thessaloniki', 'Heraklion', 'Patras', 'Larissa'],
  SWE: ['Gothenburg', 'Malmo', 'Umea', 'Lulea', 'Linkoping', 'Sundsvall'],
  NOR: ['Bergen', 'Trondheim', 'Stavanger', 'Tromso', 'Bodo'],
  FIN: ['Tampere', 'Oulu', 'Turku', 'Rovaniemi', 'Kuopio'],
  DNK: ['Aarhus', 'Nuuk'],
  IRL: ['Cork', 'Galway', 'Limerick'],
  ISL: ['Akureyri'],
  SRB: ['Nis', 'Novi Sad'],
  BLR: ['Gomel', 'Vitebsk', 'Mogilev', 'Brest', 'Grodno'],
  RUS: ['St. Petersburg', 'Novosibirsk', 'Yekaterinburg', 'Nizhny Novgorod', 'Kazan', 'Chelyabinsk', 'Omsk', 'Samara', 'Rostov-on-Don', 'Ufa', 'Krasnoyarsk', 'Voronezh', 'Volgograd', 'Perm', 'Saratov', 'Krasnodar', 'Tyumen', 'Irkutsk', 'Khabarovsk', 'Vladivostok', 'Kaliningrad', 'Murmansk', 'Arkhangelsk', 'Yakutsk', 'Sochi', 'Astrakhan', 'Sevastopol', 'Magadan', 'Petropavlovsk', 'Yuzhno-Sakhalinsk'],
  USA: ['New York', 'Los Angeles', 'Chicago', 'Houston', 'Dallas', 'Miami', 'Atlanta', 'Boston', 'Seattle', 'San Francisco', 'Denver', 'Phoenix', 'Detroit', 'Minneapolis', 'Philadelphia', 'New Orleans', 'Las Vegas', 'Salt Lake City', 'Honolulu', 'Anchorage', 'San Diego', 'Portland', 'Charlotte', 'Kansas City', 'St. Louis', 'Pittsburgh', 'Austin', 'San Antonio', 'Tampa', 'Nashville', 'Indianapolis', 'Cleveland', 'El Paso', 'Albuquerque', 'Omaha', 'Memphis', 'Jacksonville', 'Oklahoma City', 'Boise', 'San Juan'],
  CAN: ['Toronto', 'Montreal', 'Vancouver', 'Calgary', 'Edmonton', 'Winnipeg', 'Quebec City', 'Halifax', 'Saskatoon', 'Regina', 'St. John\'s', 'Thunder Bay', 'Yellowknife', 'Whitehorse', 'Victoria'],
  CHN: ['Shanghai', 'Guangzhou', 'Hong Kong', 'Chengdu', 'Chongqing', 'Wuhan', 'Tianjin', 'Nanjing', 'Hangzhou', 'Xi\'an', 'Shenyang', 'Harbin', 'Qingdao', 'Dalian', 'Kunming', 'Urumqi', 'Lhasa', 'Xiamen', 'Zhengzhou', 'Changsha', 'Fuzhou', 'Hohhot', 'Lanzhou', 'Taiyuan', 'Guiyang', 'Nanning', 'Hefei', 'Jinan', 'Nanchang', 'Changchun', 'Shijiazhuang', 'Xining', 'Yinchuan', 'Kashgar', 'Ningbo'],
  IND: ['Mumbai', 'Kolkata', 'Chennai', 'Bengaluru', 'Hyderabad', 'Ahmedabad', 'Pune', 'Jaipur', 'Lucknow', 'Surat', 'Patna', 'Bhopal', 'Nagpur', 'Kochi', 'Guwahati', 'Visakhapatnam', 'Srinagar', 'Chandigarh', 'Indore', 'Varanasi', 'Coimbatore', 'Bhubaneswar', 'Thiruvananthapuram', 'Jodhpur', 'Raipur', 'Agra', 'Madurai', 'Amritsar', 'Port Blair'],
  JPN: ['Osaka', 'Nagoya', 'Sapporo', 'Fukuoka', 'Sendai', 'Hiroshima', 'Kyoto', 'Naha', 'Niigata', 'Kanazawa', 'Nagasaki', 'Kochi'],
  KOR: ['Busan', 'Daegu', 'Gwangju', 'Daejeon', 'Jeju'],
  TWN: ['Kaohsiung', 'Taichung'],
  AUS: ['Sydney', 'Melbourne', 'Brisbane', 'Perth', 'Adelaide', 'Darwin', 'Hobart', 'Cairns', 'Alice Springs', 'Townsville'],
  NZL: ['Auckland', 'Christchurch'],
  BRA: ['Sao Paulo', 'Rio de Janeiro', 'Belo Horizonte', 'Salvador', 'Fortaleza', 'Recife', 'Porto Alegre', 'Curitiba', 'Manaus', 'Belem', 'Goiania', 'Natal', 'Florianopolis', 'Cuiaba', 'Campo Grande', 'Sao Luis', 'Maceio', 'Teresina', 'Porto Velho', 'Boa Vista', 'Rio Branco'],
  MEX: ['Guadalajara', 'Monterrey', 'Tijuana', 'Puebla', 'Ciudad Juarez', 'Merida', 'Cancun', 'Leon', 'Chihuahua', 'Hermosillo', 'Acapulco', 'Veracruz', 'Oaxaca', 'Tampico'],
  ARG: ['Cordoba', 'Rosario', 'Mendoza', 'Tucuman', 'Mar del Plata', 'Salta', 'Neuquen', 'Bahia Blanca', 'Comodoro Rivadavia', 'Bariloche', 'Ushuaia'],
  EGY: ['Alexandria', 'Port Said', 'Suez', 'Aswan', 'Luxor', 'Asyut', 'Hurghada'],
  MAR: ['Casablanca', 'Marrakesh', 'Tangier', 'Fez', 'Agadir'],
  DZA: ['Oran', 'Constantine', 'Annaba', 'Tamanrasset'],
  LBY: ['Benghazi', 'Misrata', 'Sabha'],
  SAU: ['Jeddah', 'Mecca', 'Medina', 'Dammam', 'Abha', 'Tabuk'],
  ARE: ['Dubai'],
  IRQ: ['Basra', 'Mosul', 'Erbil', 'Kirkuk'],
  SYR: ['Aleppo', 'Homs', 'Latakia'],
  ISR: ['Tel Aviv', 'Haifa', 'Beersheba'],
  IRN: ['Mashhad', 'Isfahan', 'Tabriz', 'Shiraz', 'Ahvaz', 'Bandar Abbas', 'Kerman', 'Zahedan', 'Rasht', 'Yazd', 'Kermanshah'],
  PAK: ['Karachi', 'Lahore', 'Faisalabad', 'Peshawar', 'Quetta', 'Multan', 'Hyderabad', 'Gwadar'],
  NGA: ['Lagos', 'Kano', 'Ibadan', 'Port Harcourt', 'Kaduna', 'Maiduguri', 'Enugu', 'Sokoto', 'Benin City'],
  ZAF: ['Johannesburg', 'Durban', 'Port Elizabeth', 'Bloemfontein', 'East London', 'Polokwane'],
  KEN: ['Mombasa', 'Kisumu'],
  COD: ['Lubumbashi', 'Kisangani', 'Goma', 'Mbuji-Mayi', 'Kananga'],
  VNM: ['Ho Chi Minh City', 'Da Nang', 'Hai Phong', 'Can Tho', 'Nha Trang', 'Hue'],
  IDN: ['Surabaya', 'Medan', 'Makassar', 'Bandung', 'Semarang', 'Palembang', 'Balikpapan', 'Manado', 'Banjarmasin', 'Pontianak', 'Jayapura', 'Banda Aceh', 'Kupang', 'Denpasar'],
  PHL: ['Cebu City', 'Davao', 'Zamboanga', 'Iloilo'],
  THA: ['Chiang Mai', 'Phuket', 'Hat Yai', 'Khon Kaen'],
  MMR: ['Mandalay', 'Yangon'],
  BGD: ['Chittagong', 'Khulna', 'Sylhet'],
  KAZ: ['Almaty', 'Shymkent', 'Karaganda', 'Aktobe', 'Atyrau'],
  UZB: ['Samarkand', 'Bukhara', 'Namangan'],
};

const STRATEGIC_KEYS = new Set();
for (const [iso, names] of Object.entries(STRATEGIC_BY_ISO)) {
  for (const n of names) STRATEGIC_KEYS.add(`${iso}:${n.toLowerCase()}`);
}

function isStrategicCity(iso, name) {
  return STRATEGIC_KEYS.has(`${iso}:${name.toLowerCase()}`);
}

function cleanCityName(raw, iso = '') {
  if (!raw) return '';
  let s = raw.trim();
  if (NAME_FIXUPS.has(s)) return NAME_FIXUPS.get(s);
  if (s.endsWith('-si') && s.length > 5) s = s.slice(0, -3);
  if (UMLAUT_ASCII_ISOS.has(iso)) {
    s = s
      .replace(/\bOE([a-z])/g, 'O$1')
      .replace(/\bAE([a-z])/g, 'A$1')
      .replace(/\bUE([a-z])/g, 'U$1')
      .replace(/([a-z])oe([a-z])/g, '$1o$2')
      .replace(/([a-z])ae([a-z])/g, '$1a$2');
  }
  if (NAME_FIXUPS.has(s)) return NAME_FIXUPS.get(s);
  return s;
}

function normalizeNameKey(name) {
  return name.toLowerCase().replace(/[^a-z]/g, '');
}

function isSuburbJunkName(name) {
  if (!name || name.length < 2 || name.length > 34) return true;
  if (BLOCKED_SUBURB_NAMES.has(name) || EXCLUDED_MICROSTATES.has(name)) return true;
  if (/\b(arrondissement|borough|ward|sector|municipality|prefecture|commune|district|canton|parish|suburb|zone|okrug|rayon|thi tran)\b/i.test(name)) {
    return true;
  }
  if (/^Paris\s+\d/i.test(name)) return true;
  if (/\d/.test(name)) return true;
  return false;
}

function hexDist(c1, r1, c2, r2) {
  const dxRaw = Math.abs(c1 - c2);
  const dx = Math.min(dxRaw, MAP_W - dxRaw);
  const dy = (r1 - r2) * 0.8660254;
  return Math.hypot(dx, dy);
}

/**
 * Snap (lat, lon) onto the best nearby land hex within 2 rings, STRICTLY requiring matching country
 * when allowedCountryIds is provided (prevents cross-border misplacements like Kaedi -> Senegal or Moroni -> Mozambique).
 */
function snapToLandHex(lat, lon, world, nbrs, ownerByHex, allowedCountryIds = null) {
  const h = latLonToHex(lat, lon);
  if (h.idx < 0) return -1;
  const { terrain, basePop } = world;
  const isAllowed = (cid) => {
    if (cid <= 0) return false;
    if (!allowedCountryIds || allowedCountryIds.size === 0) return true;
    return allowedCountryIds.has(cid);
  };

  if (terrain[h.idx] >= 2 && isAllowed(ownerByHex[h.idx])) {
    return h.idx;
  }

  const ring1 = [];
  const seen = new Set([h.idx]);
  let best = -1;
  let bestPop = -1;

  for (let d = 0; d < 6; d++) {
    const n = nbrs[h.idx * 6 + d];
    if (n < 0 || seen.has(n)) continue;
    seen.add(n);
    ring1.push(n);
    if (terrain[n] >= 2 && isAllowed(ownerByHex[n])) {
      const p = basePop[n];
      if (p > bestPop) { bestPop = p; best = n; }
    }
  }
  if (best >= 0) return best;

  for (let i = 0; i < ring1.length; i++) {
    const base = ring1[i] * 6;
    for (let d = 0; d < 6; d++) {
      const n2 = nbrs[base + d];
      if (n2 < 0 || seen.has(n2)) continue;
      seen.add(n2);
      if (terrain[n2] >= 2 && isAllowed(ownerByHex[n2])) {
        const p = basePop[n2];
        if (p > bestPop) { bestPop = p; best = n2; }
      }
    }
  }
  return best;
}

/**
 * Balanced per-country city quota (sweet spot between strategic/clean and HOI4/rich):
 *   - Mid-sized European powers (DEU, FRA, GBR, ITA, ESP, POL, UKR, TUR): ~12–16 cities
 *   - Smaller European states (ROU, GRC, PRT, CZE, HUN, AUT, SWE, NOR, FIN): ~4–9 cities
 *   - Compact countries (NLD, BEL, CHE, IRL, ISR, TWN): ~2–4 cities
 *   - Global giants (USA, CHN, RUS, IND, BRA, CAN, AUS, IDN, MEX): ~16–48 cities
 */
function computeCountryQuota(c, habitableHexes) {
  if (c.h <= 6) return 1;
  if (c.h <= 14) return Math.min(2, Math.max(1, c.d));
  const areaTerm = 0.44 * Math.pow(c.h, 0.41);
  const habTerm = 0.60 * Math.pow(Math.max(1, habitableHexes), 0.44);
  const popTerm = 0.92 * Math.pow(Math.max(0.2, c.p / 1_000_000), 0.36);
  const raw = Math.round(areaTerm + habTerm + popTerm);
  const areaCap = Math.max(1, Math.floor(c.h / 12) + 2);
  return Math.max(1, Math.min(50, areaCap, raw));
}

function main() {
  const t0 = Date.now();
  const hexRaw = zlib.gunzipSync(fs.readFileSync(path.join(DATA_DIR, 'world_hexes.bin.gz')));
  const world = unpackWorldHexes(hexRaw.buffer.slice(hexRaw.byteOffset, hexRaw.byteOffset + hexRaw.byteLength));
  const meta = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DATA_DIR, 'world_meta.json.gz'))).toString('utf8'));
  const nbrs = buildNeighborTable();

  const countryById = new Map();
  const countryByIso = new Map();
  for (const c of meta.countries) {
    countryById.set(c.id, c);
    countryByIso.set(c.iso, c);
  }
  const districtById = new Map();
  for (const d of meta.districts) districtById.set(d.id, d);

  const ownerByHex = new Uint16Array(TOTAL_HEXES);
  const habitableByCountry = new Map();
  for (let i = 0; i < TOTAL_HEXES; i++) {
    if (world.terrain[i] < 2) continue;
    const dist = districtById.get(world.districtId[i]);
    if (!dist) continue;
    const cid = dist.o;
    ownerByHex[i] = cid;
    if (world.basePop[i] >= 25_000) {
      habitableByCountry.set(cid, (habitableByCountry.get(cid) || 0) + 1);
    }
  }

  // ISO2 -> allowed countryId Set lookup for GeoNames strict country validation
  const iso2ToCountryIds = new Map();
  const addIso2 = (a2, cid) => {
    if (!a2 || a2 === '-99' || !cid) return;
    if (!iso2ToCountryIds.has(a2)) iso2ToCountryIds.set(a2, new Set());
    iso2ToCountryIds.get(a2).add(cid);
  };
  const admin0 = JSON.parse(fs.readFileSync(path.join(RAW_DIR, 'ne_50m_admin_0_countries.geojson'), 'utf8')).features;
  for (const f of admin0) {
    const p = f.properties || {};
    const a3 = p.ADM0_A3 || p.ISO_A3;
    const mappedA3 = TERRITORY_PARENT_ISO3.get(a3) || a3;
    const c = countryByIso.get(mappedA3);
    if (c) addIso2(p.ISO_A2, c.id);
  }
  for (const [a2, iso3] of TERRITORY_PARENT_ISO2.entries()) {
    const c = countryByIso.get(iso3);
    if (c) addIso2(a2, c.id);
  }
  // Legitimate shared border/de-facto territory pairs in 2025 baked borders
  if (countryByIso.has('SOL')) addIso2('SO', countryByIso.get('SOL').id); // Somaliland
  if (countryByIso.has('RUS')) addIso2('UA', countryByIso.get('RUS').id); // Crimea (Sevastopol)
  if (countryByIso.has('MRT')) addIso2('EH', countryByIso.get('MRT').id); // Southern Western Sahara
  if (countryByIso.has('CHN')) addIso2('TW', countryByIso.get('CHN').id); // Kinmen/Matsu coastal hexes

  // Resolve allowed country IDs for a Natural Earth feature (returns empty Set if unplayable foreign nation)
  function resolveAllowedNECountries(props) {
    const allowed = new Set();
    // Fix known Natural Earth 50m country-code bug: Kaedi is in Mauritania (MRT), not Senegal (SEN)
    const rawName = (props.nameascii || props.name || '').trim();
    if (rawName === 'Kaedi' && countryByIso.has('MRT')) {
      allowed.add(countryByIso.get('MRT').id);
      return allowed;
    }
    for (const rawCode of [props.adm0_a3, props.sov_a3]) {
      if (!rawCode) continue;
      const mapped = TERRITORY_PARENT_ISO3.get(rawCode) || rawCode;
      const c = countryByIso.get(mapped);
      if (c) allowed.add(c.id);
    }
    if (props.adm0_a3 === 'SOM' && countryByIso.has('SOL')) allowed.add(countryByIso.get('SOL').id);
    if (props.adm0_a3 === 'UKR' && countryByIso.has('RUS')) allowed.add(countryByIso.get('RUS').id);
    return allowed;
  }

  // 1. Parse Natural Earth populated places
  const neRaw = JSON.parse(fs.readFileSync(path.join(RAW_DIR, 'ne_50m_populated_places_simple.geojson'), 'utf8')).features;
  const candidatesByCountry = new Map();

  function upsertCandidate(cid, cand) {
    let list = candidatesByCountry.get(cid);
    if (!list) {
      list = [];
      candidatesByCountry.set(cid, list);
    }
    const iso = countryById.get(cid)?.iso || '';
    const nKey = normalizeNameKey(cand.name);
    for (let j = 0; j < list.length; j++) {
      const ex = list[j];
      const d = hexDist(cand.col, cand.row, ex.col, ex.row);
      const sameName = (normalizeNameKey(ex.name) === nKey);
      if (d <= 1.25 || (sameName && d <= 4.0)) {
        const candStrat = isStrategicCity(iso, cand.name);
        const exStrat = isStrategicCity(iso, ex.name);
        // Prefer iconic strategic metro (e.g. Hong Kong over Shenzhen, San Francisco over San Jose)
        let replaceIdentity = false;
        if (candStrat && !exStrat) {
          replaceIdentity = true;
        } else if (!exStrat || candStrat) {
          const candMuchBigger = cand.metroPop > ex.metroPop * 2.2 && !ex.isWorldCity;
          const exIsCanonSameCity = ex.isNE && !candMuchBigger && (sameName || ex.metroPop >= cand.metroPop * 0.55);
          if (!exIsCanonSameCity && (cand.metroPop > ex.metroPop || (cand.isNE && !ex.isNE))) {
            replaceIdentity = true;
          }
        }
        if (replaceIdentity) {
          ex.name = cand.name;
          ex.idx = cand.idx;
          ex.col = cand.col;
          ex.row = cand.row;
          ex.districtId = cand.districtId;
        } else if (sameName && !cand.isNE && ex.isNE && cand.name !== 'Geneva' && cand.name !== 'Hong Kong') {
          // Natural Earth 50m coordinates are generalized and can be off by 1 hex;
          // when merging the exact same city from GeoNames, snap to GeoNames' exact downtown hex
          // if that hex holds a significantly larger baked population peak!
          const exHexPop = world.basePop[ex.idx] || 0;
          const candHexPop = world.basePop[cand.idx] || 0;
          if (candHexPop >= exHexPop * 1.35) {
            ex.idx = cand.idx;
            ex.col = cand.col;
            ex.row = cand.row;
            ex.districtId = cand.districtId;
          }
        }
        ex.nePop = Math.max(ex.nePop, cand.nePop);
        ex.gnPop = Math.max(ex.gnPop, cand.gnPop);
        ex.metroPop = Math.max(ex.metroPop, cand.metroPop);
        ex.isAdmin1 = ex.isAdmin1 || cand.isAdmin1;
        ex.isNE = ex.isNE || cand.isNE;
        ex.isWorldCity = ex.isWorldCity || cand.isWorldCity;
        return;
      }
    }
    list.push(cand);
  }

  for (const feat of neRaw) {
    const props = feat.properties || {};
    const geom = feat.geometry || {};
    if (geom.type !== 'Point') continue;
    const [clon, clat] = geom.coordinates;
    const allowedNE = resolveAllowedNECountries(props);
    if (allowedNE.size === 0) continue; // Skip unplayable micro-island nations (e.g. Comoros/Moroni)

    const idx = snapToLandHex(clat, clon, world, nbrs, ownerByHex, allowedNE);
    if (idx < 0) continue;
    const cid = ownerByHex[idx];
    if (cid <= 0 || !allowedNE.has(cid)) continue;

    const iso = countryById.get(cid)?.iso || '';
    const rawName = props.nameascii || props.name || '';
    const name = cleanCityName(rawName, iso);
    if (!name || isSuburbJunkName(name)) continue;

    let col = idx % MAP_W;
    let row = Math.floor(idx / MAP_W);
    if (name === 'Geneva') { col = 414; row = 112; }
    const finalIdx = row * MAP_W + col;
    const finalCid = ownerByHex[finalIdx] || cid;
    const finalDid = world.districtId[finalIdx];

    const popMax = Number(props.pop_max) || Number(props.pop_min) || 0;
    const isAdmin1 = /Admin-1/i.test(props.featurecla || '') || Number(props.megacity) === 1 || Number(props.worldcity) === 1;

    upsertCandidate(finalCid, {
      name,
      idx: finalIdx,
      col,
      row,
      countryId: finalCid,
      districtId: finalDid,
      nePop: popMax,
      gnPop: 0,
      metroPop: popMax,
      isCapital: false,
      isAdmin1,
      isNE: true,
      isWorldCity: Number(props.worldcity) === 1 || Number(props.megacity) === 1,
    });
  }

  // 2. Parse GeoNames cities15000.txt (excluding PPLX boroughs/suburbs, strictly country-locked)
  const gnLines = fs.readFileSync(path.join(RAW_DIR, 'cities15000.txt'), 'utf8').split('\n');
  const ALLOWED_FC = new Set(['PPLC', 'PPLA', 'PPLA2', 'PPLA3', 'PPL']);

  for (let li = 0; li < gnLines.length; li++) {
    const line = gnLines[li];
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 15) continue;
    const fc = parts[7];
    if (!ALLOWED_FC.has(fc)) continue;

    const gnPop = parseInt(parts[14], 10) || 0;
    if (gnPop < 15_000) continue;

    const lat = parseFloat(parts[4]);
    const lon = parseFloat(parts[5]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const allowedGN = iso2ToCountryIds.get(parts[8]);
    if (!allowedGN || allowedGN.size === 0) continue; // Reject unplayable foreign countries

    const idx = snapToLandHex(lat, lon, world, nbrs, ownerByHex, allowedGN);
    if (idx < 0) continue;
    const cid = ownerByHex[idx];
    if (cid <= 0 || !allowedGN.has(cid)) continue;

    const iso = countryById.get(cid)?.iso || '';
    const rawAscii = parts[2] || parts[1] || '';
    const name = cleanCityName(rawAscii, iso);
    if (!name || isSuburbJunkName(name)) continue;

    const col = idx % MAP_W;
    const row = Math.floor(idx / MAP_W);
    const did = world.districtId[idx];
    const isAdmin1 = (fc === 'PPLA' || fc === 'PPLC');

    const hexPop = world.basePop[idx] || 0;
    const metroEst = Math.min(Math.round(gnPop * 2.3), Math.max(gnPop, Math.round(hexPop * 0.72)));

    upsertCandidate(cid, {
      name,
      idx,
      col,
      row,
      countryId: cid,
      districtId: did,
      nePop: 0,
      gnPop,
      metroPop: metroEst,
      isCapital: false,
      isAdmin1,
      isNE: false,
      isWorldCity: false,
    });
  }

  // 3. Stage 1 — Lock ALL 171 official sovereign country capitals (k = 1)
  const selected = [];
  const selectedByCountry = new Map();
  const selectedByDistrict = new Map();
  const selectedNameKeysByCountry = new Map();

  function addSelected(entry) {
    selected.push(entry);
    if (!selectedByCountry.has(entry.countryId)) selectedByCountry.set(entry.countryId, []);
    selectedByCountry.get(entry.countryId).push(entry);
    if (entry.districtId > 0) {
      if (!selectedByDistrict.has(entry.districtId)) selectedByDistrict.set(entry.districtId, []);
      selectedByDistrict.get(entry.districtId).push(entry);
    }
    if (!selectedNameKeysByCountry.has(entry.countryId)) selectedNameKeysByCountry.set(entry.countryId, new Set());
    selectedNameKeysByCountry.get(entry.countryId).add(normalizeNameKey(entry.name));
  }

  for (const c of meta.countries) {
    const capIdx = c.ch;
    const capCol = capIdx % MAP_W;
    const capRow = Math.floor(capIdx / MAP_W);
    const capName = cleanCityName(c.cn, c.iso);
    const capDid = world.districtId[capIdx] || c.cd;

    let bestPop = Math.max(world.basePop[capIdx] || 0, 50_000);
    const cands = candidatesByCountry.get(c.id) || [];
    const capKey = normalizeNameKey(capName);
    for (const cand of cands) {
      if (normalizeNameKey(cand.name) === capKey || hexDist(capCol, capRow, cand.col, cand.row) <= 1.55) {
        bestPop = Math.max(bestPop, cand.metroPop, cand.nePop, cand.gnPop);
        cand.used = true;
      }
    }
    if (CAPITAL_METRO_FLOOR.has(capName)) {
      bestPop = Math.max(bestPop, CAPITAL_METRO_FLOOR.get(capName));
    }

    addSelected({
      name: capName,
      col: capCol,
      row: capRow,
      idx: capIdx,
      pop: Math.round(bestPop),
      isCapital: true,
      countryId: c.id,
      districtId: capDid,
    });
  }

  const quotaByCountry = new Map();
  for (const c of meta.countries) {
    const hh = habitableByCountry.get(c.id) || 0;
    quotaByCountry.set(c.id, computeCountryQuota(c, hh));
  }

  function canPlace(cand, country, strictMode = true) {
    const nKeys = selectedNameKeysByCountry.get(cand.countryId);
    if (nKeys && nKeys.has(normalizeNameKey(cand.name))) return false;

    const isCompactCountry = country.h <= 120;
    const isStrategic = isStrategicCity(country.iso, cand.name);
    const isMajorMetro = cand.metroPop >= 1_200_000 || cand.isWorldCity || isStrategic;

    const sameCountryMin = strictMode
      ? (isStrategic ? 1.72 : (isMajorMetro ? 2.20 : (isCompactCountry ? 2.40 : 3.75)))
      : (isStrategic ? 1.65 : (isMajorMetro ? 2.00 : (isCompactCountry ? 2.15 : 3.30)));

    for (let i = 0; i < selected.length; i++) {
      const s = selected[i];
      const d = hexDist(cand.col, cand.row, s.col, s.row);
      if (d < 1.55) return false;
      if (s.pop >= 4_500_000 && cand.metroPop < 900_000 && !isStrategic && d < 4.0) {
        return false;
      }
      if (s.countryId === cand.countryId) {
        if (d < sameCountryMin) return false;
      } else {
        const borderMin = (isMajorMetro || s.pop >= 1_000_000) ? 1.75 : 2.45;
        if (d < borderMin) return false;
      }
    }
    return true;
  }

  function nearestSameCountryDist(cand) {
    const list = selectedByCountry.get(cand.countryId) || [];
    let best = 999;
    for (let i = 0; i < list.length; i++) {
      const d = hexDist(cand.col, cand.row, list[i].col, list[i].row);
      if (d < best) best = d;
    }
    return best;
  }

  function scoreCandidate(cand, iso) {
    const popLog = Math.log10(Math.max(10_000, cand.metroPop));
    const spread = Math.min(nearestSameCountryDist(cand), 10.0) / 10.0;
    let mult = 1.0 + 0.14 * spread;
    if (cand.isAdmin1) mult *= 1.07;
    if (cand.isNE) mult *= 1.04;
    if (cand.isWorldCity) mult *= 1.10;
    if (isStrategicCity(iso, cand.name)) mult *= 1.22;
    return popLog * mult;
  }

  // 4. Stage 2 — Global Major Metro Pass (reserves ~35% of each multi-district country's quota
  //    for Stage 3 District Anchors so distant regions like Vladivostok, Kaliningrad, Alaska,
  //    Hawaii, Lhasa, and Guwahati are never starved by clustered eastern megacities!)
  const allMajor = [];
  for (const [cid, list] of candidatesByCountry.entries()) {
    const iso = countryById.get(cid)?.iso || '';
    for (const cand of list) {
      if (!cand.used && (cand.metroPop >= 1_000_000 || cand.isWorldCity || isStrategicCity(iso, cand.name))) {
        allMajor.push(cand);
      }
    }
  }
  allMajor.sort((a, b) => {
    const aIso = countryById.get(a.countryId)?.iso || '';
    const bIso = countryById.get(b.countryId)?.iso || '';
    const aWeight = a.metroPop * (isStrategicCity(aIso, a.name) ? 1.6 : 1.0);
    const bWeight = b.metroPop * (isStrategicCity(bIso, b.name) ? 1.6 : 1.0);
    return bWeight - aWeight;
  });

  for (const cand of allMajor) {
    if (cand.used) continue;
    const country = countryById.get(cand.countryId);
    if (!country) continue;
    const quota = quotaByCountry.get(cand.countryId) || 1;
    // Reserve up to 35% of quota for uncovered districts in Stage 3
    const reserve = country.d >= 5 ? Math.min(Math.floor(quota * 0.35), Math.max(2, Math.floor(country.d * 0.6))) : 0;
    const stage2Cap = Math.max(1, quota - reserve);
    if ((selectedByCountry.get(cand.countryId) || []).length >= stage2Cap) continue;
    if (!canPlace(cand, country, true)) continue;
    cand.used = true;
    addSelected({
      name: cand.name,
      col: cand.col,
      row: cand.row,
      idx: cand.idx,
      pop: Math.round(cand.metroPop),
      isCapital: false,
      countryId: cand.countryId,
      districtId: cand.districtId,
    });
  }

  // 5. Stage 3 — District Anchor Pass (gives every populated/strategic uncovered parent district its primary hub)
  const districtsByPop = meta.districts.slice().sort((a, b) => b.p - a.p);
  for (const dist of districtsByPop) {
    const cid = dist.o;
    const country = countryById.get(cid);
    if (!country) continue;
    const quota = quotaByCountry.get(cid) || 1;
    if ((selectedByCountry.get(cid) || []).length >= quota) continue;
    if ((selectedByDistrict.get(dist.id) || []).length > 0) continue;

    const cands = (candidatesByCountry.get(cid) || []).filter((x) => !x.used && x.districtId === dist.id);
    if (cands.length === 0) continue;

    const minPopFloor = dist.p >= 2_500_000 ? 110_000 : (dist.p >= 600_000 ? 55_000 : 22_000);
    let best = null;
    let bestScore = -1;
    for (const cand of cands) {
      if (cand.metroPop < minPopFloor && !isStrategicCity(country.iso, cand.name)) continue;
      if (!canPlace(cand, country, true)) continue;
      const sc = scoreCandidate(cand, country.iso);
      if (sc > bestScore) {
        bestScore = sc;
        best = cand;
      }
    }
    if (best) {
      best.used = true;
      addSelected({
        name: best.name,
        col: best.col,
        row: best.row,
        idx: best.idx,
        pop: Math.round(best.metroPop),
        isCapital: false,
        countryId: cid,
        districtId: dist.id,
      });
    }
  }

  // 6. Stage 4 — Greedy Per-Country Quota Fill (proportional density + spatial spread)
  const countriesByPop = meta.countries.slice().sort((a, b) => b.p - a.p);
  for (const country of countriesByPop) {
    const cid = country.id;
    const quota = quotaByCountry.get(cid) || 1;
    const cands = (candidatesByCountry.get(cid) || []).filter((x) => !x.used);
    if (cands.length === 0) continue;

    const popPerHex = country.p / Math.max(1, country.h);
    const minFloor = popPerHex >= 180_000 ? 180_000
      : (popPerHex >= 80_000 ? 115_000
        : (popPerHex >= 25_000 ? 75_000 : 35_000));

    for (const strict of [true, false]) {
      while ((selectedByCountry.get(cid) || []).length < quota) {
        let best = null;
        let bestScore = -1;
        for (let i = 0; i < cands.length; i++) {
          const cand = cands[i];
          if (cand.used) continue;
          if (cand.metroPop < minFloor && !isStrategicCity(country.iso, cand.name)) continue;
          if (!canPlace(cand, country, strict)) continue;
          const sc = scoreCandidate(cand, country.iso);
          if (sc > bestScore) {
            bestScore = sc;
            best = cand;
          }
        }
        if (!best) break;
        best.used = true;
        addSelected({
          name: best.name,
          col: best.col,
          row: best.row,
          idx: best.idx,
          pop: Math.round(best.metroPop),
          isCapital: false,
          countryId: cid,
          districtId: best.districtId,
        });
      }
    }
  }

  // 7. Sort final places: capitals first (pop desc), then non-capitals (pop desc)
  selected.sort((a, b) => {
    if (a.isCapital !== b.isCapital) return a.isCapital ? -1 : 1;
    return b.pop - a.pop;
  });

  // 8. Adjacent Population-Peak Snapping Pass:
  //    For every city, check all 6 adjacent land hexes in the SAME country that neither contain
  //    nor touch any other city. If the most populous eligible neighbor has >= 1.5x population
  //    (or >= 2.25x if the city is already sitting on an Urban Metropolis hex, preventing
  //    separate adjacent metros like Hong Kong/Shenzhen or Dortmund/Essen from merging),
  //    snap the city cleanly onto its real urban/population peak!
  const occupiedHexes = new Set(selected.map((s) => s.idx));
  const snappedLogs = [];
  for (let i = 0; i < selected.length; i++) {
    const s = selected[i];
    if (s.isCapital && PINNED_CAPITALS.has(s.name)) continue;
    if (s.name === 'Geneva' || s.name === 'Hong Kong' || s.name === 'Sihanoukville') continue;

    const curIdx = s.idx;
    const curPop = world.basePop[curIdx] || 0;
    const curIsUrban = world.terrain[curIdx] === TERRAIN.URBAN;
    const minRatio = curIsUrban ? 2.25 : 1.5;

    let bestN = -1;
    let bestPop = curPop;
    for (let d = 0; d < 6; d++) {
      const n = nbrs[curIdx * 6 + d];
      if (n < 0 || world.terrain[n] < 2) continue;
      if (ownerByHex[n] !== s.countryId) continue;
      if (occupiedHexes.has(n)) continue;
      // Must not touch any other city
      let touchesOther = false;
      for (let d2 = 0; d2 < 6; d2++) {
        const n2 = nbrs[n * 6 + d2];
        if (n2 >= 0 && n2 !== curIdx && occupiedHexes.has(n2)) {
          touchesOther = true;
          break;
        }
      }
      if (touchesOther) continue;
      const np = world.basePop[n] || 0;
      if (np > bestPop) {
        bestPop = np;
        bestN = n;
      }
    }

    if (bestN >= 0 && bestPop >= curPop * minRatio) {
      occupiedHexes.delete(curIdx);
      occupiedHexes.add(bestN);
      const oldCol = s.col;
      const oldRow = s.row;
      s.idx = bestN;
      s.col = bestN % MAP_W;
      s.row = Math.floor(bestN / MAP_W);
      s.districtId = world.districtId[bestN];
      snappedLogs.push(
        `${countryById.get(s.countryId)?.iso} ${s.name}${s.isCapital ? '*' : ''} [${oldCol},${oldRow}]->[${s.col},${s.row}] (${curPop.toLocaleString()} -> ${bestPop.toLocaleString()})`
      );
    }
  }
  console.log(`[bake_places] Snapped ${snappedLogs.length} cities onto richer adjacent same-country hexes:`);
  for (const line of snappedLogs) console.log(`   ${line}`);

  // Final hard assertion: 100% of placed cities sit on land inside their assigned country
  for (const s of selected) {
    if (world.terrain[s.idx] < 2 || ownerByHex[s.idx] !== s.countryId) {
      throw new Error(`Invalid placement for ${s.name} at [${s.col},${s.row}]`);
    }
  }

  const compact = selected.map((s) => ({
    n: s.name,
    c: s.col,
    r: s.row,
    p: s.pop,
    k: s.isCapital ? 1 : 0,
  }));

  const jsonBytes = Buffer.from(JSON.stringify(compact), 'utf8');
  const gzBytes = zlib.gzipSync(jsonBytes, { level: 9 });
  const outPath = path.join(DATA_DIR, 'world_places.json.gz');
  fs.writeFileSync(outPath, gzBytes);

  console.log(`[bake_places] Wrote ${compact.length} balanced cities (${gzBytes.length.toLocaleString()} bytes gz) in ${Date.now() - t0} ms`);

  const auditIsos = [
    'USA', 'CHN', 'RUS', 'IND', 'BRA', 'CAN', 'AUS', 'IDN', 'MEX', 'ARG',
    'DEU', 'FRA', 'GBR', 'ITA', 'ESP', 'POL', 'UKR', 'TUR', 'JPN', 'IRN',
    'PAK', 'NGA', 'EGY', 'ZAF', 'VNM', 'KOR', 'ROU', 'GRC', 'PRT', 'CZE',
    'HUN', 'AUT', 'SWE', 'NOR', 'FIN', 'NLD', 'BEL', 'CHE', 'IRL', 'ISR', 'TWN',
  ];
  console.log('\n--- Balanced City Audit ---');
  for (const iso of auditIsos) {
    const c = countryByIso.get(iso);
    if (!c) continue;
    const list = (selectedByCountry.get(c.id) || []).slice().sort((a, b) => (b.isCapital - a.isCapital) || (b.pop - a.pop));
    const names = list.map((x) => `${x.name}${x.isCapital ? '*' : ''}`).join(', ');
    console.log(`${iso} (${String(list.length).padStart(2)}/${String(quotaByCountry.get(c.id)).padStart(2)}): ${names}`);
  }
}

main();
