'use strict';

const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');

const outputPath = path.resolve(__dirname, '../skills/xiantao/assets/synthetic.xlsx');
const values = {
  Control: [3.1, 3.5, 3.8, 4.0, 4.2, 4.4, 4.7, 4.9, 5.0, 5.3, 5.5, 5.9],
  Treatment: [4.2, 4.6, 4.9, 5.1, 5.3, 5.6, 5.8, 6.0, 6.2, 6.5, 6.8, 7.1],
};
const rows = Object.entries(values).flatMap(([group, observations]) =>
  observations.map(value => ({ group, value }))
);

const workbook = XLSX.utils.book_new();
workbook.Props = {
  Title: 'Synthetic cloud-rain plot fixture',
  Subject: 'Internal Xiantao adapter test data',
  Author: 'Xiantao skill prototype',
  Comments: 'Artificial observations for software testing. Candidate group/value layout awaits remote schema validation.',
  CreatedDate: new Date('2026-11-12T00:00:00.000Z'),
};
const worksheet = XLSX.utils.json_to_sheet(rows, { header: ['group', 'value'] });
worksheet['!cols'] = [{ wch: 16 }, { wch: 12 }];
XLSX.utils.book_append_sheet(workbook, worksheet, 'Synthetic');
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
XLSX.writeFile(workbook, outputPath);

const savedWorkbook = XLSX.readFile(outputPath);
const savedRows = XLSX.utils.sheet_to_json(savedWorkbook.Sheets.Synthetic);
if (savedRows.length !== rows.length || savedRows.some(row => typeof row.value !== 'number')) {
  throw new Error('The synthetic workbook failed the round-trip check.');
}

console.log(JSON.stringify({
  file: outputPath,
  data_kind: 'synthetic',
  rows: savedRows.length,
  columns: ['group', 'value'],
  remote_schema_verified: false,
}, null, 2));
