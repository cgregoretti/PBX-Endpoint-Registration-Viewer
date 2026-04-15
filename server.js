require('dotenv').config();
const express = require('express');
const axios = require('axios');
const { spawn } = require('child_process');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Parse Active IP from voapp HTML response
function parseActiveIP(html) {
  const match = html.match(/<h3>Active Server<\/h3>[\s\S]*?<tbody>[\s\S]*?<\/td><td>([\d.]+)<\/td>/);
  return match ? match[1] : null;
}

// Fetch the host key fingerprint via ssh-keyscan so plink can verify it without prompting
function getHostKeyFingerprint(ip) {
  return new Promise((resolve, reject) => {
    const keyscan = spawn('ssh-keyscan', ['-t', 'ed25519', ip]);
    let keyscanOut = '';

    keyscan.stdout.on('data', (data) => { keyscanOut += data.toString(); });

    keyscan.on('close', () => {
      if (!keyscanOut.trim()) {
        return reject(new Error(`ssh-keyscan returned no key for ${ip}`));
      }
      // Pipe keyscan output into ssh-keygen -lf - to get the SHA256 fingerprint
      const keygen = spawn('ssh-keygen', ['-lf', '-']);
      let fingerprint = '';

      keygen.stdout.on('data', (data) => { fingerprint += data.toString(); });

      keygen.on('close', () => {
        // Extract SHA256:xxxx from output like: 256 SHA256:abc... ip (ED25519)
        const match = fingerprint.match(/(SHA256:\S+)/);
        if (!match) return reject(new Error(`Could not parse fingerprint from: ${fingerprint}`));
        resolve(match[1]);
      });

      keygen.stdin.write(keyscanOut);
      keygen.stdin.end();
    });

    keyscan.on('error', (err) => reject(err));
  });
}

// Run remote command via plink
async function runRemoteCommand(ip, command) {
  const fingerprint = await getHostKeyFingerprint(ip);

  return new Promise((resolve, reject) => {
    const plinkPath = 'C:\\Program Files\\PuTTY\\plink.exe';
    const args = [
      '-batch',
      '-hostkey', fingerprint,
      '-i', process.env.SSH_KEY_PATH,
      '-pw', process.env.SSH_KEY_PASSPHRASE,
      `${process.env.VOAPP_USERNAME}@${ip}`,
      command
    ];

    const plink = spawn(plinkPath, args);
    let stdout = '';
    let stderr = '';

    plink.stdout.on('data', (data) => { stdout += data.toString(); });
    plink.stderr.on('data', (data) => { stderr += data.toString(); });

    plink.on('close', (code) => {
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(stderr || `plink exited with code ${code}`));
      } else {
        resolve(stdout.trim());
      }
    });

    plink.on('error', (err) => reject(err));
  });
}

app.post('/api/search', async (req, res) => {
  const { pbx, gun } = req.body;

  if (!pbx || !gun) {
    return res.status(400).json({ error: 'PBX name and GUN are required.' });
  }

  try {
    // Step 1 & 2: Fetch Active Server IP from voapp
    const voappResponse = await axios.get(`https://8x8.tools/voapp/?pbx=${encodeURIComponent(pbx)}`, {
      auth: {
        username: process.env.VOAPP_USERNAME,
        password: process.env.VOAPP_PASSWORD
      }
    });

    const activeIP = parseActiveIP(voappResponse.data);
    if (!activeIP) {
      return res.status(404).json({ error: `No active server found for PBX: ${pbx}` });
    }

    // Steps 3-5: SSH and run grep command
    const remoteCommand =
      'cd /usr/local/ipbx/IntraSwitch/http/out/ && ' +
      [
        `grep -A1 "${gun}" "${pbx}".{log.{300..1},log} 2>/dev/null`,
        `grep "create mEndpoint"`,
        `awk '{gsub(/\\(|\\)|mEndpoint/,""); print $1,$2,$13}'`,
        `cut -d";" -f1`,
        `cut -d"-" -f2,3,4`
      ].join(' | ');

    const output = await runRemoteCommand(activeIP, remoteCommand);

    const results = output
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0)
      .map(line => {
        // Output format: "MM-DD HH:MM:SS,ms] sip:GUN@IP:PORT[;transport=TLS]"
        const dateMatch = line.match(/^(\d{2}-\d{2})\s+([\d:,]+)\]/);
        const sipMatch = line.match(/sip:[^@]+@([\d.]+):(\d+)/);
        return {
          timestamp: dateMatch ? `${dateMatch[1]} ${dateMatch[2].replace(/,\d+$/, '')}` : '',
          ip: sipMatch ? sipMatch[1] : '',
          port: sipMatch ? sipMatch[2] : '',
          raw: line
        };
      });

    res.json({ activeIP, pbx, gun, results });

  } catch (err) {
    const message = err.response
      ? `voapp request failed: ${err.response.status}`
      : err.message;
    res.status(500).json({ error: message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`PBX Endpoint Viewer running at http://localhost:${PORT}`);
});
