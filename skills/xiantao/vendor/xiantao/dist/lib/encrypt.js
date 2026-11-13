import{Buffer as e}from"node:buffer";const n={encryption(r){return e.from(encodeURI(JSON.stringify(r)),"utf8").toString("base64").replace(/=/g,"")}};export{n as encrypt};
