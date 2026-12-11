// Vercel serverless function: streams the built Ghostgram IPA through this site, so the link
// works from Safari / ESign / Feather without touching GitHub's release host.
//
// The version is pinned by IPA_TAG (env var on the project); .github/workflows/ghostgram-ipa.yml
// creates the release under the tag `ghostgram-ipa-<full sha>`.

const OWNER = process.env.IPA_REPO_OWNER || 'pomjj';
const REPO = process.env.IPA_REPO_NAME || 'ghostgram';
// A signed release wins over the unsigned CI build: /api/manifest points here once SIGNED_TAG is set.
const SIGNED = Boolean(process.env.SIGNED_TAG);
const TAG = process.env.SIGNED_TAG || process.env.IPA_TAG;
const ASSET = (SIGNED ? process.env.SIGNED_ASSET : process.env.IPA_ASSET) || 'Ghostgram.ipa';

module.exports = async (req, res) => {
  if (!TAG) {
    res.status(500).json({ error: 'IPA_TAG is not configured for this project' });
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
      res.status(response.status).json({ error: 'release ' + TAG + ' not found (' + response.status + ')' });
      return;
    }
    release = await response.json();
  } catch (error) {
    res.status(502).json({ error: String(error) });
    return;
  }

  const asset = (release.assets || []).find((entry) => entry.name === ASSET);
  if (!asset) {
    res.status(404).json({ error: ASSET + ' is not attached to ' + TAG });
    return;
  }

  // Metadata only: the page shows the size without downloading the whole file.
  if (req.query && (req.query.meta === '1' || req.query.meta === 'true')) {
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.status(200).json({
      tag: TAG,
      asset: ASSET,
      size: asset.size,
      updatedAt: asset.updated_at,
      downloadUrl: asset.browser_download_url,
      version: release.tag_name,
    });
    return;
  }

  // Range requests are forwarded: ESign and installers probe the file before downloading it.
  const assetHeaders = {};
  if (req.headers.range) assetHeaders.Range = req.headers.range;
  if (token) assetHeaders.Authorization = 'Bearer ' + token;

  let upstream;
  try {
    upstream = await fetch(asset.url, {
      headers: Object.assign({}, assetHeaders, { Accept: 'application/octet-stream' }),
      redirect: 'follow',
    });
  } catch (error) {
    res.status(502).json({ error: String(error) });
    return;
  }

  if (!upstream.ok && upstream.status !== 206) {
    res.status(upstream.status).json({ error: 'GitHub returned ' + upstream.status });
    return;
  }

  res.statusCode = upstream.status;
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment; filename="' + ASSET + '"');
  res.setHeader('Accept-Ranges', 'bytes');
  ['content-length', 'content-range'].forEach(function (header) {
    const value = upstream.headers.get(header);
    if (value) res.setHeader(header, value);
  });

  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
  } finally {
    res.end();
  }
};
