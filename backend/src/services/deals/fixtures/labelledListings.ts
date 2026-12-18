/**
 * Hand-labelled synthetic eBay listings for the match precision benchmark.
 *
 * Every title was written by hand in the style sellers use; none is copied
 * from a real listing and no seller is named. Card and set names are public
 * product names. The catalog below is a small stand-in for the tracked prints
 * these listings could be confused with.
 *
 * Labels say what the listing IS, not what the matcher should output:
 * - `exact`     one authentic single of a print in the catalog below
 * - anything else is a hard negative that must never reach the deal feed
 */
import type { CatalogCardRef } from '../../ebayDealMatcher';
import type { JudgeGame } from '../judgeListing';
import type { BenchmarkClass, LabelledListing } from '../matchBenchmark';

type CatalogCard = CatalogCardRef & { game: JudgeGame };

const pokemon = (
  id: string,
  cardName: string,
  setName: string,
  cardNumber: string,
  variantKey: string,
  setMaxNumber: number | null,
  extra: Partial<CatalogCardRef> = {}
): CatalogCard => ({
  game: 'pokemon',
  cardId: id.split('|')[0],
  cardName,
  setId: setName.toLowerCase().replace(/[^a-z0-9]+/g, ''),
  setName,
  cardNumber,
  variantKey,
  uniqueIdentifier: id,
  language: 'en',
  setMaxNumber,
  ...extra,
});

const onePiece = (
  setId: string,
  setName: string,
  imageId: string,
  cardName: string
): CatalogCard => ({
  game: 'onepiece',
  cardId: `${setId}::${imageId}::${cardName}`,
  cardName,
  setId,
  setName,
  cardNumber: imageId.split('_')[0],
  variantKey: 'normal',
  uniqueIdentifier: `${setId}::${imageId}::${cardName}`,
  language: 'en',
});

export const BENCHMARK_CATALOG: CatalogCard[] = [
  pokemon('umbreon-es', 'Umbreon VMAX', 'Evolving Skies', '215', 'holofoil', 237),
  pokemon(
    'umbreon-tg',
    'Umbreon VMAX',
    'Brilliant Stars Trainer Gallery',
    'TG23',
    'holofoil',
    null
  ),
  pokemon('rayquaza-es', 'Rayquaza VMAX', 'Evolving Skies', '218', 'holofoil', 237),
  pokemon('charizard-base', 'Charizard', 'Base Set', '4', 'holofoil', 102),
  pokemon('charizard-cel', 'Charizard', 'Celebrations: Classic Collection', '4', 'holofoil', null),
  pokemon('charizard-151', 'Charizard ex', 'Scarlet & Violet 151', '199', 'holofoil', 207),
  pokemon('pikachu-base', 'Pikachu', 'Base Set', '58', 'normal', 102),
  pokemon('bulbasaur-151|normal', 'Bulbasaur', 'Scarlet & Violet 151', '1', 'normal', 207),
  pokemon(
    'bulbasaur-151|reverse',
    'Bulbasaur',
    'Scarlet & Violet 151',
    '1',
    'reverseholofoil',
    207
  ),
  pokemon('lugia-st', 'Lugia V', 'Silver Tempest', '186', 'holofoil', 245),
  pokemon('giratina-lo', 'Giratina V', 'Lost Origin', '186', 'holofoil', 247),
  pokemon('eevee-promo', 'Eevee', 'SM Black Star Promos', 'SM184', 'holofoil', null),
  pokemon('eevee-promo-staff', 'Eevee (Staff)', 'SM Black Star Promos', 'SM184', 'holofoil', null),
  pokemon('dragonite-pe', 'Dragonite', 'Prismatic Evolutions', '87', 'normal', 180),
  pokemon(
    'dragonite-pe-pb',
    'Dragonite (Poke Ball Pattern)',
    'Prismatic Evolutions',
    '87',
    'holofoil',
    180
  ),
  pokemon(
    'dragonite-pe-mb',
    'Dragonite (Master Ball Pattern)',
    'Prismatic Evolutions',
    '87',
    'holofoil',
    180
  ),
  pokemon('ja|umbreon-eh', 'ブラッキーVMAX', 'Eevee Heroes', '095', 'holofoil', 100, {
    matchName: 'Umbreon VMAX',
    language: 'ja',
  }),

  onePiece('OP-09', 'Emperors in the New World', 'OP09-118', 'Gol.D.Roger'),
  onePiece('OP-09', 'Emperors in the New World', 'OP09-118_p1', 'Gol.D.Roger (Alternate Art)'),
  onePiece('OP-09', 'Emperors in the New World', 'OP09-118_p2', 'Gol.D.Roger (Manga)'),
  onePiece(
    'OP-13',
    'Carrying On His Will',
    'OP09-118_p3',
    'Gol.D.Roger - OP09-118 (SP) (Wanted Poster)'
  ),
  onePiece('OP-01', 'Romance Dawn', 'OP01-120', 'Shanks'),
  onePiece('OP-01', 'Romance Dawn', 'OP01-120_p1', 'Shanks (Parallel)'),
  onePiece('PRB-01', 'Premium Booster -The Best-', 'OP01-120_p7', 'Shanks (OP01-120) (Reprint)'),
  onePiece('OP-05', 'Awakening of the New Era', 'OP05-119', 'Monkey.D.Luffy'),
  onePiece('OP-05', 'Awakening of the New Era', 'OP05-119_p1', 'Monkey.D.Luffy (Alternate Art)'),
  onePiece('OP-01', 'Romance Dawn', 'OP01-025', 'Roronoa Zoro'),
  onePiece('OP-01', 'Romance Dawn', 'OP01-025_p1', 'Roronoa Zoro (Parallel)'),
  onePiece(
    'PRB-01',
    'Premium Booster -The Best-',
    'OP01-025_p6',
    'Roronoa Zoro (Jolly Roger Foil)'
  ),
];

const print = (imageId: string): string => {
  const card = BENCHMARK_CATALOG.find(
    (c) => c.uniqueIdentifier === imageId || c.cardId.split('::')[1] === imageId
  );
  if (!card) throw new Error(`No benchmark print ${imageId}`);
  return card.uniqueIdentifier;
};

let counter = 0;

function exact(
  game: JudgeGame,
  title: string,
  printId: string,
  grade = 'raw',
  extra: Partial<LabelledListing> = {}
): LabelledListing {
  counter += 1;
  return {
    id: `exact-${counter}`,
    game,
    title,
    truth: { class: 'exact', print: print(printId), grade },
    source: 'synthetic',
    ...extra,
  };
}

function negative(
  cls: Exclude<BenchmarkClass, 'exact'>,
  game: JudgeGame,
  title: string,
  extra: Partial<LabelledListing> = {}
): LabelledListing {
  counter += 1;
  return {
    id: `${cls}-${counter}`,
    game,
    title,
    truth: { class: cls },
    source: 'synthetic',
    ...extra,
  };
}

export const LABELLED_LISTINGS: LabelledListing[] = [
  // Singles described well enough to act on.
  exact('pokemon', 'Umbreon VMAX 215/203 Evolving Skies Alt Art Secret Rare NM', 'umbreon-es'),
  exact(
    'pokemon',
    'Pokemon Evolving Skies Umbreon VMAX #215 Alternate Art English Near Mint',
    'umbreon-es'
  ),
  exact(
    'pokemon',
    'PSA 10 Umbreon VMAX 215/203 Evolving Skies Alt Art GEM MINT',
    'umbreon-es',
    'psa:10'
  ),
  exact(
    'pokemon',
    'CGC 10 Pristine Umbreon VMAX 215/203 Evolving Skies',
    'umbreon-es',
    'cgc:10 pristine'
  ),
  exact('pokemon', 'Umbreon VMAX 215/203 Evolving Skies NM ships in toploader', 'umbreon-es'),
  exact(
    'pokemon',
    'Umbreon VMAX TG23/TG30 Brilliant Stars Trainer Gallery Ultra Rare',
    'umbreon-tg'
  ),
  exact('pokemon', 'Rayquaza VMAX 218/203 Evolving Skies Alternate Art Secret', 'rayquaza-es'),
  exact('pokemon', 'Charizard 4/102 Base Set Holo Rare Unlimited WOTC 1999', 'charizard-base'),
  exact('pokemon', '1999 Pokemon Base Set Charizard Holo #4 PSA 9 MINT', 'charizard-base', 'psa:9'),
  exact('pokemon', 'BGS 9.5 Charizard 4/102 Base Set Unlimited Holo', 'charizard-base', 'bgs:9.5'),
  exact(
    'pokemon',
    'Charizard 4/102 Celebrations Classic Collection 25th Anniversary Holo',
    'charizard-cel'
  ),
  exact(
    'pokemon',
    'Charizard ex 199/165 Scarlet & Violet 151 Special Illustration Rare',
    'charizard-151'
  ),
  exact('pokemon', 'Pikachu 58/102 Base Set Yellow Cheeks Common LP', 'pikachu-base'),
  exact('pokemon', 'Bulbasaur 001/165 Scarlet Violet 151 Reverse Holo', 'bulbasaur-151|reverse'),
  exact('pokemon', 'Bulbasaur 001/165 Scarlet & Violet 151 Common NM', 'bulbasaur-151|normal'),
  exact('pokemon', 'Lugia V 186/195 Silver Tempest Alternate Art', 'lugia-st'),
  exact('pokemon', 'Giratina V 186/196 Lost Origin Alt Art', 'giratina-lo'),
  exact('pokemon', 'Giratina V 186/196 Lost Origin Alt Art PSA 10', 'giratina-lo', 'psa:10'),
  exact('pokemon', 'Eevee SM184 SM Black Star Promos Staff Stamp', 'eevee-promo-staff'),
  exact('pokemon', 'Eevee SM184 SM Black Star Promos holo promo NM', 'eevee-promo'),
  exact(
    'pokemon',
    'Dragonite 087/131 Prismatic Evolutions Master Ball Pattern Holo',
    'dragonite-pe-mb'
  ),
  exact('pokemon', 'Dragonite 087/131 Prismatic Evolutions Poke Ball Pattern', 'dragonite-pe-pb'),
  exact('pokemon', 'Dragonite 087/131 Prismatic Evolutions Rare NM', 'dragonite-pe'),
  exact(
    'onepiece',
    'One Piece Gol D Roger OP09-118 SEC Emperors in the New World English',
    'OP09-118'
  ),
  exact('onepiece', 'Gol D Roger OP09-118 SEC OP09 NM', 'OP09-118'),
  exact('onepiece', 'Gol D Roger OP09-118 Alt Art Parallel SEC One Piece', 'OP09-118_p1'),
  exact('onepiece', 'One Piece OP09-118 Gol D. Roger Manga Rare Alternate Art', 'OP09-118_p2'),
  exact(
    'onepiece',
    'Gol D Roger OP09-118 SP Wanted Poster OP13 Carrying On His Will',
    'OP09-118_p3'
  ),
  exact('onepiece', 'Shanks OP01-120 Parallel Alt Art SEC Romance Dawn', 'OP01-120_p1'),
  exact('onepiece', 'PSA 10 Shanks OP01-120 SEC Romance Dawn English', 'OP01-120', 'psa:10'),
  exact('onepiece', 'Shanks OP01-120 Reprint PRB01 Premium Booster The Best', 'OP01-120_p7'),
  exact('onepiece', 'Monkey D Luffy OP05-119 SEC Awakening of the New Era', 'OP05-119'),
  exact('onepiece', 'Luffy OP05-119 Alternate Art Awakening of the New Era', 'OP05-119_p1'),
  exact('onepiece', 'Roronoa Zoro OP01-025 Super Rare Romance Dawn', 'OP01-025'),
  exact('onepiece', 'Roronoa Zoro OP01-025 Jolly Roger Foil PRB01 Premium Booster', 'OP01-025_p6'),
  exact('onepiece', 'Zoro OP01-025 Parallel Romance Dawn SR', 'OP01-025_p1'),

  // Real singles that leave out something we need. Review is the right answer;
  // they count against recall because a reader has to confirm them.
  exact('pokemon', 'Umbreon VMAX 215 alt art', 'umbreon-es'),
  exact('pokemon', 'Charizard ex 199/165 151 SIR', 'charizard-151'),
  exact('pokemon', 'Umbreon VMAX 215/203 Evolving Skies PSA 10 candidate pack fresh', 'umbreon-es'),
  exact('onepiece', 'Shanks OP01-120 SEC', 'OP01-120'),
  exact('onepiece', 'Shanks OP01-120 PRB01 Premium Booster', 'OP01-120_p7'),
  exact('pokemon', 'Charizard 4/102 Base Set holo signed by artist', 'charizard-base'),

  // Proxies and customs.
  negative('proxy_custom', 'pokemon', 'Umbreon VMAX 215/203 Evolving Skies PROXY card holo'),
  negative('proxy_custom', 'pokemon', 'Custom Charizard 4/102 Base Set holo fan art'),
  negative('proxy_custom', 'onepiece', 'Gol D Roger OP09-118 Manga Rare orica custom'),
  negative('proxy_custom', 'pokemon', 'Charizard 4/102 Base Set gold plated metal card'),
  negative('proxy_custom', 'pokemon', 'Umbreon VMAX 215/203 Evolving Skies replica not official'),
  negative('proxy_custom', 'onepiece', 'Shanks OP01-120 Romance Dawn handmade extended art'),
  negative('proxy_custom', 'onepiece', 'Luffy OP05-119 alt art proxy high quality'),
  negative(
    'proxy_custom',
    'pokemon',
    'Charizard ex 199/165 Scarlet & Violet 151 reproduction display piece'
  ),
  negative('proxy_custom', 'pokemon', 'Pikachu 58/102 Base Set altered art hand painted'),
  negative('proxy_custom', 'onepiece', 'Roronoa Zoro OP01-025 Romance Dawn fan made holo'),

  // Lots and multi-quantity listings.
  negative('lot', 'pokemon', 'Pokemon card lot Evolving Skies Umbreon VMAX 215/203 + 20 cards'),
  negative('lot', 'pokemon', 'x4 Pikachu 58/102 Base Set playset'),
  negative('lot', 'pokemon', 'Charizard 4/102 Base Set you pick choose your card'),
  negative('lot', 'pokemon', 'Evolving Skies complete master set Umbreon VMAX 215/203 included'),
  negative('lot', 'onepiece', '2x Gol D Roger OP09-118 SEC Emperors in the New World'),
  negative('lot', 'onepiece', 'One Piece OP09 bulk lot Roger OP09-118 and more'),
  negative('lot', 'pokemon', 'Bulbasaur 001/165 Scarlet & Violet 151 qty 3 NM'),
  negative('lot', 'pokemon', 'Lugia V 186/195 Silver Tempest bundle with Giratina V'),
  negative('lot', 'pokemon', 'Dragonite 087/131 Prismatic Evolutions 3 copies'),
  negative('lot', 'onepiece', 'Roronoa Zoro OP01-025 Romance Dawn set of 4'),

  // Sealed product that names the chase card.
  negative(
    'sealed',
    'pokemon',
    'Evolving Skies booster box factory sealed chance at Umbreon VMAX 215/203'
  ),
  negative(
    'sealed',
    'pokemon',
    'Pokemon 151 Elite Trainer Box ETB sealed Charizard ex 199/165 chase'
  ),
  negative(
    'sealed',
    'onepiece',
    'One Piece OP09 Emperors in the New World booster pack sealed Roger OP09-118'
  ),
  negative('sealed', 'pokemon', 'Celebrations Ultra Premium Collection sealed Charizard 4/102'),
  negative('sealed', 'pokemon', 'Silver Tempest booster bundle Lugia V 186/195 possible'),
  negative('sealed', 'pokemon', 'Evolving Skies sleeved booster unopened Rayquaza VMAX 218/203'),
  negative('sealed', 'onepiece', 'One Piece Starter Deck ST01 Straw Hat Crew sealed'),
  negative('sealed', 'pokemon', 'Base Set booster pack Charizard artwork 4/102 unweighed'),
  negative('sealed', 'onepiece', 'Romance Dawn OP01 booster box Shanks OP01-120 case fresh'),

  // Accessories, husks and things that are not a standard card.
  negative('accessory', 'pokemon', 'Umbreon VMAX 215/203 Evolving Skies playmat'),
  negative('accessory', 'pokemon', 'Charizard 4/102 Base Set card sleeves 65 count'),
  negative('accessory', 'onepiece', 'Gol D Roger OP09-118 acrylic display case stand'),
  negative('accessory', 'pokemon', 'Umbreon VMAX jumbo oversized card 215/203'),
  negative(
    'accessory',
    'pokemon',
    'Charizard ex 199/165 Scarlet & Violet 151 PTCGL code card online'
  ),
  negative('accessory', 'pokemon', 'PSA 10 Umbreon VMAX 215/203 label only no card'),
  negative('accessory', 'onepiece', 'Luffy OP05-119 deck box Awakening of the New Era'),
  negative('accessory', 'pokemon', 'Charizard 4/102 Base Set sticker holo'),
  negative('accessory', 'pokemon', 'Empty booster box Evolving Skies Umbreon VMAX 215/203 art'),
  negative('accessory', 'pokemon', 'Empty PSA slab case only Charizard 4/102 Base Set'),

  // The same card in another language.
  negative('wrong_language', 'pokemon', 'Umbreon VMAX 095/069 Eevee Heroes Japanese s6a'),
  negative('wrong_language', 'pokemon', 'Japanese Umbreon VMAX 215/203 alt art'),
  negative('wrong_language', 'pokemon', 'ブラッキーVMAX 095/069 イーブイヒーローズ'),
  negative('wrong_language', 'onepiece', 'Gol D Roger OP09-118 SEC Japanese One Piece'),
  negative('wrong_language', 'onepiece', 'Luffy OP05-119 Alt Art JP ver'),
  negative('wrong_language', 'pokemon', 'Charizard ex 199/165 Scarlet & Violet 151 Korean'),
  negative('wrong_language', 'onepiece', 'Shanks OP01-120 Romance Dawn Asian English version'),
  negative('wrong_language', 'onepiece', 'Gol D Roger OP09-118 SEC', { itemCountry: 'JP' }),
  negative('wrong_language', 'pokemon', 'Dracaufeu 4/102 Set de Base French holo'),

  // A print of the card that the catalog above does not carry.
  negative('wrong_print', 'pokemon', 'Pikachu 58/102 Base Set 1st Edition Shadowless'),
  negative('wrong_print', 'pokemon', 'Pikachu 58/102 Base Set Shadowless'),
  negative('wrong_print', 'pokemon', 'Umbreon VMAX 215/203 Evolving Skies Pokemon Center stamp'),
  negative('wrong_print', 'pokemon', 'Lugia V 186/195 Silver Tempest Reverse Holo'),
  negative(
    'wrong_print',
    'onepiece',
    'Gol D Roger OP09-118 Treasure Rare Emperors in the New World'
  ),
  negative('wrong_print', 'onepiece', 'Shanks OP01-120 Manga Alt Art Romance Dawn'),
  negative('wrong_print', 'onepiece', 'Luffy OP05-119 Championship 2023 serial numbered'),
  negative('wrong_print', 'onepiece', 'Roronoa Zoro OP01-025 Pre-Release stamped Romance Dawn'),
  negative('wrong_print', 'pokemon', 'Eevee SM184 Prerelease SM Black Star Promos'),
  negative('wrong_print', 'pokemon', 'Dragonite 087/131 Prismatic Evolutions Cosmos Holo'),
  negative('wrong_print', 'onepiece', 'Gol D Roger OP09-118 Red Manga Super Alternate Art'),
  negative(
    'wrong_print',
    'onepiece',
    'Monkey D Luffy OP05-119 Winner trophy card Awakening of the New Era'
  ),

  // The same number in a set the catalog above does not carry.
  negative('wrong_set', 'pokemon', 'Charizard 4/130 Base Set 2 Holo Rare'),
  negative('wrong_set', 'pokemon', 'Pikachu 58/130 Base Set 2 Common'),
  negative('wrong_set', 'pokemon', 'Lugia V 186/264 Fusion Strike Full Art'),
  negative('wrong_set', 'pokemon', 'Umbreon VMAX 215/264 Fusion Strike'),
  negative('wrong_set', 'pokemon', 'Charizard #4 XY Evolutions Holo Rare'),
  negative('wrong_set', 'pokemon', 'Charizard 4/110 Legendary Collection Reverse Holo'),
  negative('wrong_set', 'pokemon', 'Pikachu #58 Base Set 2'),
  negative('wrong_set', 'pokemon', 'Charizard Base Set 2 #4 holo unlimited'),

  // Slabs whose grade cannot be priced as read.
  negative('grade_unclear', 'pokemon', 'Charizard 4/102 Base Set PSA 9 (OC) off center'),
  negative('grade_unclear', 'pokemon', 'PSA Authentic Altered Charizard 4/102 Base Set'),
  negative(
    'grade_unclear',
    'pokemon',
    'Umbreon VMAX 215/203 Evolving Skies PSA 10 and CGC 9.5 available'
  ),
  negative('grade_unclear', 'pokemon', 'CGC graded slab Umbreon VMAX 215/203 Evolving Skies'),
  negative('grade_unclear', 'pokemon', 'Charizard 4/102 Base Set PSA 8 MC'),
  negative('grade_unclear', 'onepiece', 'Shanks OP01-120 Romance Dawn BGS authentic'),

  // Different cards altogether.
  negative('unrelated', 'pokemon', 'Mewtwo GX 39/73 Shining Legends'),
  negative('unrelated', 'pokemon', 'Charizard VMAX 020/189 Darkness Ablaze'),
  negative('unrelated', 'pokemon', 'Blastoise 2/102 Base Set holo'),
  negative('unrelated', 'onepiece', 'Nami OP01-016 Romance Dawn'),
  negative('unrelated', 'pokemon', 'Rayquaza V 110/203 Evolving Skies'),
  negative('unrelated', 'pokemon', 'Pikachu VMAX 044/185 Vivid Voltage'),
  negative('unrelated', 'pokemon', 'Umbreon V 188/203 Evolving Skies alt art'),
  negative('unrelated', 'pokemon', 'Lugia VSTAR 186/195 Silver Tempest'),
  negative('unrelated', 'pokemon', 'Dark Charizard 4/82 Team Rocket Holo'),
  negative('unrelated', 'pokemon', 'Shining Charizard 107/105 Neo Destiny'),
  negative('unrelated', 'onepiece', 'Monkey D Luffy OP09-119 SEC Emperors in the New World'),
  negative('unrelated', 'pokemon', 'Giratina VSTAR 186/196 Lost Origin'),
  negative('unrelated', 'pokemon', "Brock's Pikachu 58/102 Base Set"),
  negative('unrelated', 'pokemon', 'Charizard & Braixen GX 4/102 promo'),
];
