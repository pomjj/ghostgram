// Signed-IPA manifest for itms-services. iOS downloads this plist, checks that the .ipa inside is
// signed with a certificate it trusts, and shows the system "Install" dialog when it is.
//
// Where the signed IPA comes from, in priority order:
//   1. SIGNED_IPA_URL  - any https URL (e.g. a signed build hosted by a signing service).
//   2. SIGNED_TAG      - a release tag in IPA_REPO_OWNER/IPA_REPO_NAME carrying SIGNED_ASSET.
//   3. Neither set     - the page falls back to the on-device signer flow, no dead button.
//
// Without any of that this endpoint answers 409: an unsigned IPA opened through itms-services
// produces the "Cannot connect to <host>" dialog, never an install.

const OWNER = process.env.IPA_REPO_OWNER || 'pomjj';
const REPO = process.env.IPA_REPO_NAME || 'ghostgram';
const TAG = process.env.SIGNED_TAG;
const ASSET = process.env.SIGNED_ASSET || 'Ghostgram.ipa';
const DIRECT_URL = process.env.SIGNED_IPA_URL;
const BUNDLE_ID = process.env.IPA_BUNDLE_ID || 'org.ghostgram.app';
const TITLE = process.env.IPA_TITLE || 'Ghostgram';
const VERSION = process.env.IPA_VERSION || '13.5';

function origin(req) {
  if (req.headers['x-forwarded-proto'] && req.headers.host) {
    return req.headers['x-forwarded-proto'] + '://' + req.headers.host;
  }
  return 'https://' + (req.headers.host || 'ghostgram-install.vercel.app');
}

function plist(url) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>items</key>',
    '  <array>',
    '    <dict>',
    '      <key>assets</key>',
    '      <array>',
    '        <dict>',
    '          <key>kind</key>',
    '          <string>software-package</string>',
    '          <key>url</key>',
    '          <string>' + url + '</string>',
    '        </dict>',
    '      </array>',
    '      <key>metadata</key>',
    '      <dict>',
    '        <key>bundle-identifier</key>',
    '        <string>' + BUNDLE_ID + '</string>',
    '        <key>bundle-version</key>',
    '        <string>' + VERSION + '</string>',
    '        <key>kind</key>',
    '        <string>software</string>',
    '        <key>title</key>',
    '        <string>' + TITLE + '</string>',
    '      </dict>',
    '    </dict>',
    '  </array>',
    '</dict>',
    '</plist>',
    '',
  ];
  return lines.join('\n');
}

module.exports = async (req, res) => {
  const probe = Boolean(req.query && (req.query.probe === '1' || req.query.probe === 'true'));
  const selfIpa = origin(req) + '/api/ipa';

  // A signed build hosted anywhere: no GitHub lookup needed.
  if (DIRECT_URL) {
    if (probe) {
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.status(200).json({ signed: true, ipaUrl: DIRECT_URL, bundleId: BUNDLE_ID, version: VERSION, source: 'url' });
      return;
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="manifest.plist"');
    res.status(200).send(plist(DIRECT_URL));
    return;
  }

  if (!TAG) {
    if (probe) {
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.status(200).json({ signed: false, ipaUrl: selfIpa, bundleId: BUNDLE_ID, version: VERSION });
      return;
    }
    res.status(409).json({ error: 'SIGNED_TAG is not configured: no signed build to install over the air' });
    return;
  }

  const token = process.env.IPA_GITHUB_TOKEN;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ghostgram-site',
  };
  if (token) headers.Authorization = 'Bearer ' + token;

  let release;
  try {
    const response = await fetch(
      'https://api.github.com/repos/' + OWNER + '/' + REPO + '/releases/tags/' + encodeURIComponent(TAG),
      { headers }
    );
    if (!response.ok) {
      if (probe) {
        res.status(200).json({ signed: false, ipaUrl: selfIpa, reason: 'release ' + TAG + ' not found' });
        return;
      }
      res.status(response.status).json({ error: 'release ' + TAG + ' not found (' + response.status + ')' });
      return;
    }
    release = await response.json();
  } catch (error) {
    if (probe) {
      res.status(200).json({ signed: false, ipaUrl: selfIpa, reason: String(error) });
      return;
    }
    res.status(502).json({ error: String(error) });
    return;
  }

  const asset = (release.assets || []).find((entry) => entry.name === ASSET);
  if (!asset) {
    if (probe) {
      res.status(200).json({ signed: false, ipaUrl: selfIpa, reason: ASSET + ' is not attached to ' + TAG });
      return;
    }
    res.status(404).json({ error: ASSET + ' is not attached to ' + TAG });
    return;
  }

  if (probe) {
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.status(200).json({
      signed: true,
      ipaUrl: selfIpa,
      bundleId: BUNDLE_ID,
      version: VERSION,
      tag: TAG,
      size: asset.size,
      source: 'release',
    });
    return;
  }

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="manifest.plist"');
  res.status(200).send(plist(selfIpa));
};
