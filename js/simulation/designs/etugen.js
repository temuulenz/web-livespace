// Etugen Hub & Coffee — хоёр заал: А заал (тавилга, төгөлдөр хуур) ба Б заал (лангуутай).
// Кафены хуудас болон эзний самбар дээр заал бүр тусдаа таб болж харагдана (js/features/cafe/plan-tabs.js).
// Заалыг admin дээр тааруулаад экспортолсон JSON-ийн preset/overrides/items-ийг доорх тохирох хэсэгт тавина.
const LOOK = {"name":"Etugen","base":"minimal","floorStyle":"terrazzo","floor":"#ECE7DF","wall":"#3E3A36","wood":"#C9A27A","sofa":"#E3B4A4","plant":"#5E9B4E","accent":"#F2C230"};

const HALL_A = {
  preset: "minimal",
  look: LOOK,
  overrides: {"windowBar":null,"rug":null,"round":[],"long":[],"sofas":[],"chairs":[],"plants":[],"shelves":[],"cuts":null,"vip":null,"door":{"side":"top","at":605},"windows":[],"counter":{"x":676,"y":400,"w":100,"h":100}},
  items: [
  {"id":"t-1","type":"table","name":"1-р ширээ","x":110,"y":95,"w":56,"h":40,"rot":0,"shape":"round","n":0,"s":0,"wl":0,"e":0},
  {"id":"sofa-1a","type":"sofa","x":110,"y":57,"w":86,"h":34,"rot":180,"seats":2},
  {"id":"sofa-1b","type":"sofa","x":110,"y":133,"w":86,"h":34,"rot":0,"seats":2},
  {"id":"t-2","type":"table","name":"2-р ширээ","x":110,"y":238,"w":56,"h":40,"rot":0,"shape":"round","n":0,"s":0,"wl":0,"e":0},
  {"id":"sofa-2a","type":"sofa","x":110,"y":200,"w":86,"h":34,"rot":180,"seats":2},
  {"id":"sofa-2b","type":"sofa","x":110,"y":276,"w":86,"h":34,"rot":0,"seats":2},
  {"id":"t-7","type":"table","name":"7-р ширээ","x":372,"y":92,"w":70,"h":40,"rot":0,"shape":"round","n":0,"s":0,"wl":0,"e":0},
  {"id":"sofa-7a","type":"sofa","x":372,"y":54,"w":100,"h":34,"rot":180,"seats":3},
  {"id":"sofa-7b","type":"sofa","x":372,"y":130,"w":100,"h":34,"rot":0,"seats":3},
  {"id":"t-3","type":"table","name":"3-р ширээ","x":240,"y":90,"w":44,"h":44,"rot":0,"shape":"round","n":1,"s":1,"wl":1,"e":1},
  {"id":"t-4","type":"table","name":"4-р ширээ","x":240,"y":205,"w":38,"h":38,"rot":0,"shape":"square","n":1,"s":1,"wl":1,"e":1},
  {"id":"t-8","type":"table","name":"8-р ширээ","x":440,"y":190,"w":44,"h":44,"rot":0,"shape":"round","n":1,"s":1,"wl":1,"e":1},
  {"id":"t-9","type":"table","name":"9-р ширээ","x":545,"y":170,"w":44,"h":44,"rot":0,"shape":"round","n":1,"s":1,"wl":1,"e":1},
  {"id":"t-10","type":"table","name":"10-р ширээ","x":655,"y":150,"w":44,"h":44,"rot":0,"shape":"round","n":1,"s":1,"wl":1,"e":1},
  {"id":"t-11","type":"table","name":"11-р ширээ","x":495,"y":280,"w":32,"h":32,"rot":0,"shape":"round","n":1,"s":0,"wl":1,"e":1},
  {"id":"t-12","type":"table","name":"12-р ширээ","x":605,"y":262,"w":32,"h":32,"rot":0,"shape":"round","n":1,"s":0,"wl":1,"e":1},
  {"id":"t-13","type":"table","name":"13-р ширээ","x":710,"y":262,"w":32,"h":32,"rot":0,"shape":"round","n":1,"s":0,"wl":1,"e":1},
  {"id":"t-5","type":"table","name":"5-р ширээ","x":132,"y":410,"w":46,"h":170,"rot":0,"shape":"square","n":0,"s":0,"wl":5,"e":5},
  {"id":"t-6","type":"table","name":"6-р ширээ","x":242,"y":410,"w":40,"h":170,"rot":0,"shape":"square","n":0,"s":0,"wl":5,"e":5},
  {"id":"planter-a","type":"wall","x":600,"y":100,"w":340,"h":8,"rot":0,"material":"wall","color":"#2F2A26","gap":51,"gapw":80,"name":"Ургамалтай хашлага"},
  {"id":"pa-0","type":"plant","x":440,"y":100,"w":22,"h":22},
  {"id":"pa-1","type":"plant","x":470,"y":100,"w":22,"h":22},
  {"id":"pa-2","type":"plant","x":500,"y":100,"w":22,"h":22},
  {"id":"pa-3","type":"plant","x":530,"y":100,"w":22,"h":22},
  {"id":"pa-4","type":"plant","x":560,"y":100,"w":22,"h":22},
  {"id":"pa-5","type":"plant","x":650,"y":100,"w":22,"h":22},
  {"id":"pa-6","type":"plant","x":680,"y":100,"w":22,"h":22},
  {"id":"pa-7","type":"plant","x":710,"y":100,"w":22,"h":22},
  {"id":"pa-8","type":"plant","x":740,"y":100,"w":22,"h":22},
  {"id":"pa-9","type":"plant","x":765,"y":100,"w":22,"h":22},
  {"id":"piano","type":"wall","x":535,"y":462,"w":190,"h":24,"rot":0,"material":"wall","color":"#1F1B18","gap":50,"gapw":0,"name":"Төгөлдөр хуур"},
  {"id":"piano-keys","type":"panel","name":"Товчлуур","x":535,"y":482,"w":170,"h":8,"color":"#FFFFFF"},
  {"id":"lb-piano","type":"label","x":535,"y":440,"w":120,"h":20,"text":"Төгөлдөр хуур"},
  {"id":"pa-c1","type":"plant","x":40,"y":480,"w":36,"h":36},
  {"id":"pa-c2","type":"plant","x":330,"y":480,"w":30,"h":30},
  {"id":"lb-a","type":"label","x":110,"y":32,"w":80,"h":20,"text":"А заал"}
  ]
};

const HALL_B = {
  preset: "minimal",
  look: LOOK,
  overrides: {"windowBar":null,"rug":null,"round":[],"long":[],"sofas":[],"chairs":[],"plants":[],"shelves":[],"cuts":null,"vip":null,"door":{"side":"bottom","at":655},"windows":[],"counter":{"x":24,"y":410,"w":340,"h":100}},
  items: [
  {"id":"t-16","type":"table","name":"16-р ширээ","x":373,"y":168,"w":213,"h":60,"rot":0,"shape":"square","n":6,"s":6,"wl":0,"e":0},
  {"id":"planter-b1","type":"wall","x":395,"y":236,"w":223,"h":8,"rot":0,"material":"wall","color":"#2F2A26","gap":50,"gapw":0,"name":"Ургамалтай хашлага"},
  {"id":"pb1-0","type":"plant","x":296,"y":236,"w":20,"h":20},
  {"id":"pb1-1","type":"plant","x":324,"y":236,"w":20,"h":20},
  {"id":"pb1-2","type":"plant","x":352,"y":236,"w":20,"h":20},
  {"id":"pb1-3","type":"plant","x":380,"y":236,"w":20,"h":20},
  {"id":"pb1-4","type":"plant","x":408,"y":236,"w":20,"h":20},
  {"id":"pb1-5","type":"plant","x":436,"y":236,"w":20,"h":20},
  {"id":"pb1-6","type":"plant","x":464,"y":236,"w":20,"h":20},
  {"id":"pb1-7","type":"plant","x":492,"y":236,"w":20,"h":20},
  {"id":"t-14","type":"table","name":"14-р ширээ","x":356,"y":300,"w":44,"h":44,"rot":0,"shape":"round","n":1,"s":1,"wl":1,"e":1},
  {"id":"t-15","type":"table","name":"15-р ширээ","x":462,"y":294,"w":44,"h":44,"rot":0,"shape":"round","n":1,"s":1,"wl":1,"e":1},
  {"id":"column","type":"plant","x":588,"y":119,"w":30,"h":30},
  {"id":"t-18","type":"table","name":"18-р ширээ","x":655,"y":170,"w":56,"h":40,"rot":0,"shape":"round","n":0,"s":0,"wl":0,"e":0},
  {"id":"sofa-18a","type":"sofa","x":655,"y":132,"w":86,"h":34,"rot":180,"seats":2},
  {"id":"sofa-18b","type":"sofa","x":655,"y":208,"w":86,"h":34,"rot":0,"seats":2},
  {"id":"t-19","type":"table","name":"19-р ширээ","x":700,"y":262,"w":28,"h":28,"rot":0,"shape":"round","n":0,"s":0,"wl":1,"e":1},
  {"id":"t-20","type":"table","name":"20-р ширээ","x":742,"y":133,"w":40,"h":84,"rot":0,"shape":"square","n":0,"s":0,"wl":2,"e":0},
  {"id":"t-21","type":"table","name":"21-р ширээ","x":742,"y":223,"w":40,"h":84,"rot":0,"shape":"square","n":0,"s":0,"wl":2,"e":0},
  {"id":"planter-b2","type":"wall","x":662,"y":334,"w":210,"h":8,"rot":0,"material":"wall","color":"#2F2A26","gap":50,"gapw":0,"name":"Ургамалтай хашлага"},
  {"id":"pb2-0","type":"plant","x":570,"y":334,"w":20,"h":20},
  {"id":"pb2-1","type":"plant","x":598,"y":334,"w":20,"h":20},
  {"id":"pb2-2","type":"plant","x":626,"y":334,"w":20,"h":20},
  {"id":"pb2-3","type":"plant","x":654,"y":334,"w":20,"h":20},
  {"id":"pb2-4","type":"plant","x":682,"y":334,"w":20,"h":20},
  {"id":"pb2-5","type":"plant","x":710,"y":334,"w":20,"h":20},
  {"id":"pb2-6","type":"plant","x":738,"y":334,"w":20,"h":20},
  {"id":"bar-tek","type":"bar","name":"Тек","x":190,"y":384,"w":320,"h":20,"rot":180,"stools":7},
  {"id":"display","type":"display","name":"Амттаны витрин","x":480,"y":460,"w":80,"h":60},
  {"id":"lb-b","type":"label","x":80,"y":32,"w":80,"h":20,"text":"Б заал"},
  {"id":"lb-tek","type":"label","x":190,"y":326,"w":150,"h":20,"text":"Тек · 7 өндөр сандал"}
  ]
};

export default {
  id: 'etugen',
  name: 'Etugen Hub & Coffee',
  cafes: { ids: [], names: ['Etugen Hub & Coffee', 'Etugen Student Hub', 'Etugen Hub', 'Etugen Coffee', 'Этүгэн'] },
  // Табгүй газар (жагсаалт, admin засварлагч) эхний заал буюу А заал зурагдана.
  layout: HALL_A,
  plans: [
    { id: 'hall-a', name: 'А заал', floor: 1, order: 0, layout: HALL_A },
    { id: 'hall-b', name: 'Б заал', floor: 1, order: 1, layout: HALL_B }
  ]
};
