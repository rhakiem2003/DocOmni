const fs = require('node:fs');
const { parseRetailReceipt } = require('../retail-receipt-parser');
const lines = JSON.parse(fs.readFileSync('test/fixtures/retail-supermarket-image6-paddle-lines.json', 'utf8'));
const text = ['DESKRIPSI QTY HARGA TOTAL','PROMINA BB6 C/MUS PROMINA SM AY&SY1 1 1 14,290 15,290 14.290 15.290','YEOS GRASS JELY/D 6,490 6,490','MILO RTD115 2 2,490 4.980','RINSO MATIC T/LOA LUX B/W SOFT ROSE 11 25,090 22,590 25,090 22.590','DOWNY KONS.F/PINK 1 2 27 890 200 27,890 400','PLASTIC SHOP.BAG2','Sub Total (Termasuk PPN) 451,190','can-BCA (DEBIT) 451,190'].join('\n');
const parsed = parseRetailReceipt(text, lines, lines);
for (const row of parsed.rows) console.log(JSON.stringify({d:row.description,q:row.quantity,p:row.unitPrice,t:row.lineTotal,amb:row.ambiguousColumns,e:row.numericEvidence.map(x=>x.text),src:row.sourceText}));
