// build-db.js
const fs = require('fs');

const TYPE_KEY = {
  1: 'normal', 2: 'fighting', 3: 'flying', 4: 'poison', 5: 'ground',
  6: 'rock', 7: 'bug', 8: 'ghost', 9: 'steel', 10: 'fire',
  11: 'water', 12: 'grass', 13: 'electric', 14: 'psychic', 15: 'ice',
  16: 'dragon', 17: 'dark', 18: 'fairy'
};

const BASE = 'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv';

function parseCSV(text) {
  return text.trim().split(/\r?\n/).slice(1).map(line => line.split(','));
}

// 정답 비교용 정규화 (소문자, 공백/기호 제거, 일본어 히라가나->가타카나 변환)
function normalizeAnswer(str) {
  return (str || '')
    .toLowerCase()
    .replace(/[\u3041-\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .replace(/[\s\-'.:]/g, '');
}

async function buildDatabase() {
  const forceRebuild = process.argv.includes('--force');
  if (!forceRebuild && fs.existsSync('./pokemon_db.json')) {
    try {
      const ex = JSON.parse(fs.readFileSync('./pokemon_db.json', 'utf-8'));
      if (Array.isArray(ex) && ex.length > 500 && ex[0].names?.en && ex[0].names?.ja) {
        console.log(`✅ 기존 3개 국어 DB 확인 완료 (${ex.length}마리). 빌드를 건너뜁니다.`);
        return;
      }
    } catch (e) {}
  }

  console.log('PokeAPI GitHub에서 한/영/일 전 세대 포켓몬 DB 생성 중...');
  const [spTxt, nmTxt, pkTxt, tpTxt] = await Promise.all([
    fetch(BASE + '/pokemon_species.csv').then(r => r.text()),
    fetch(BASE + '/pokemon_species_names.csv').then(r => r.text()),
    fetch(BASE + '/pokemon.csv').then(r => r.text()),
    fetch(BASE + '/pokemon_types.csv').then(r => r.text())
  ]);

  const speciesMap = new Map();
  for (const r of parseCSV(spTxt)) {
    speciesMap.set(Number(r[0]), {
      gen: Number(r[2]) || 1,
      is_legendary: r[8] === '1' || r[9] === '1'
    });
  }

  // language_id: 3(한국어), 9(영어), 11(일본어), 1(일본어 가나 백업)
  const nameMap = new Map();
  for (const r of parseCSV(nmTxt)) {
    const sid = Number(r[0]);
    const langId = r[1];
    const name = r[2];
    if (!nameMap.has(sid)) nameMap.set(sid, {});
    const obj = nameMap.get(sid);
    if (langId === '3') obj.ko = name;
    else if (langId === '9') obj.en = name;
    else if (langId === '11') obj.ja = name;
    else if (langId === '1' && !obj.ja) obj.ja = name;
  }

  const typeMap = new Map();
  for (const r of parseCSV(tpTxt)) {
    const pid = Number(r[0]);
    const tid = Number(r[1]);
    if (!TYPE_KEY[tid]) continue;
    if (!typeMap.has(pid)) typeMap.set(pid, []);
    typeMap.get(pid).push(TYPE_KEY[tid]);
  }

  const finalDB = [];
  for (const r of parseCSV(pkTxt)) {
    const id = Number(r[0]);
    const identifier = r[1];
    const specId = Number(r[2]);
    const isDef = r[7] === '1';

    const sp = speciesMap.get(specId);
    const baseNames = nameMap.get(specId);
    const types = typeMap.get(id);
    if (!sp || !baseNames?.ko || !baseNames?.en || !baseNames?.ja || !types?.length) continue;

    const isMega = /-mega|-primal/.test(identifier);
    const isRegional = /-alola|-galar|-hisui|-paldea/.test(identifier);
    if (!isDef && !isMega && !isRegional) continue;

    let ko = baseNames.ko, en = baseNames.en, ja = baseNames.ja;
    if (isMega) {
      const suf = identifier.endsWith('-x') ? 'X' : identifier.endsWith('-y') ? 'Y' : '';
      const isPrimal = identifier.includes('-primal');
      ko = (isPrimal ? '원시' : '메가') + ko + suf;
      en = (isPrimal ? 'Primal ' : 'Mega ') + en + (suf ? ' ' + suf : '');
      ja = (isPrimal ? 'ゲンシ' : 'メガ') + ja + suf;
    } else if (isRegional) {
      const isAlola = identifier.includes('-alola');
      const isGalar = identifier.includes('-galar');
      const isHisui = identifier.includes('-hisui');
      ko = (isAlola ? '알로라 ' : isGalar ? '가라르 ' : isHisui ? '히스이 ' : '팔데아 ') + ko;
      en = (isAlola ? 'Alolan ' : isGalar ? 'Galarian ' : isHisui ? 'Hisuian ' : 'Paldean ') + en;
      ja = (isAlola ? 'アローラ' : isGalar ? 'ガラル' : isHisui ? 'ヒスイ' : 'パルデア') + ja;
    }

    const accepted = Array.from(new Set([
      normalizeAnswer(ko), normalizeAnswer(baseNames.ko),
      normalizeAnswer(en), normalizeAnswer(baseNames.en),
      normalizeAnswer(ja), normalizeAnswer(baseNames.ja)
    ]));

    finalDB.push({
      id,
      dex: specId,
      names: { ko, en, ja },
      accepted_answers: accepted,
      types,
      is_single: types.length === 1,
      gen: sp.gen,
      is_mega: isMega,
      is_regional: isRegional,
      is_legendary: sp.is_legendary,
      img: `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${id}.png`
    });
  }

  fs.writeFileSync('./pokemon_db.json', JSON.stringify(finalDB, null, 2), 'utf-8');
  console.log(`🎉 완료! 총 ${finalDB.length}마리의 한/영/일 포켓몬 데이터가 저장되었습니다!`);
}

buildDatabase();