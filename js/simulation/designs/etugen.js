// Etugen Hub & Coffee — Б заал (лангуутай). Байрлал ойролцоо; admin дээр тааруулаад экспортолсон JSON-оо энд тавина.
export default {
  id: 'etugen',
  name: 'Etugen Hub & Coffee',
  cafes: { ids: [], names: ['Etugen Hub & Coffee', 'Etugen Hub', 'Etugen Coffee', 'Этүгэн'] },
  layout: {
    preset: 'minimal',
    look: {"name":"Etugen","base":"minimal","floorStyle":"terrazzo","floor":"#ECE7DF","wall":"#3E3A36","wood":"#C9A27A","sofa":"#E3B4A4","plant":"#5E9B4E","accent":"#F2C230"},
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
  }
};