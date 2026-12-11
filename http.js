const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const PORT = 8123;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ico': 'image/x-icon' };

let version = 0;
const mtime = new Map();

function track(file) {
  fs.watchFile(file, { interval: 300 }, (cur) => {
    if (cur.mtimeMs !== mtime.get(file)) {
      mtime.set(file, cur.mtimeMs);
      version++;
    }
  });
  try { mtime.set(file, fs.statSync(file).mtimeMs); } catch (e) {}
}

const indexFile = path.join(__dirname, 'index.html');
track(indexFile);

const liveScript = `<script>
(function(){
  var v = ${'__V__'};
  setInterval(function(){
    fetch('/__ver').then(function(r){return r.text();}).then(function(t){
      if (t && t !== String(v)) location.reload();
    }).catch(function(){});
  }, 500);
})();
</script>`;

http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);

  if (p === '/__ver') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(String(version)); return; }

  if (p === '/') p = '/index.html';
  const fp = path.join(__dirname, p);

  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(fp);
    if (ext === '.html') {
      let html = data.toString('utf-8');
      html = html.replace('</body>', liveScript.replace('__V__', String(version)) + '\n</body>');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, () => {
  console.log('Tubing on http://localhost:' + PORT);
  const url = 'http://localhost:' + PORT;
  if (process.platform === 'win32') exec('start "" ' + url);
  else if (process.platform === 'darwin') exec('open ' + url);
  else exec('xdg-open ' + url);
});