import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, ExternalLink, Loader2, Plus, Search } from 'lucide-react';
import type { VideoInfo, VideoSearchResponse, VideoSearchScope, XSessionInfo, XSessionSettings } from '../../../shared/types';
import { VIDEO_SEARCH_PLATFORM_IDS, VIDEO_SEARCH_SITES } from '../../../shared/videoSearchPlatforms';

const methodLabel = (method: string): string =>
  method === 'native' ? 'native' : method === 'native-auth' ? 'session' : method === 'api' ? 'api' : 'index';


const safeExternalHref = (raw?: string): string | undefined => {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
};

export function VideoSearch({ onAdd, queuedUrls, disabled }: {
  onAdd: (video: VideoInfo) => void;
  queuedUrls: Set<string>;
  disabled: boolean;
}) {
  const [scope, setScope] = useState<VideoSearchScope>('all');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VideoSearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [xSession, setXSession] = useState<XSessionSettings | null>(null);
  const [xSessionInfo, setXSessionInfo] = useState<XSessionInfo | null>(null);
  const [xSessionError, setXSessionError] = useState<string | null>(null);
  const [xApiStatus, setXApiStatus] = useState<{ configured: boolean; source: 'stored' | 'env' | null } | null>(null);
  const [xApiDraft, setXApiDraft] = useState('');
  const [xLoginBusy, setXLoginBusy] = useState(false);
  const [xLoginNote, setXLoginNote] = useState<string | null>(null);

  useEffect(() => {
    window.api.getXSession?.()
      .then((saved) => setXSession(saved))
      .catch(() => { /* older preload without X session support */ });
    window.api.getXSessionInfo?.()
      .then((info) => setXSessionInfo(info))
      .catch(() => { /* session status is optional for older preloads */ });
    window.api.getXApiStatus?.()
      .then((status) => setXApiStatus(status))
      .catch(() => { /* X API token support is optional */ });
  }, []);

  const showXSession = scope === 'all' || scope === 'twitter';

  const refreshXSessionInfo = async () => {
    try {
      setXSessionInfo(await window.api.getXSessionInfo());
    } catch {
      /* keep the previous status */
    }
  };

  async function saveXSession(next: XSessionSettings) {
    setXSessionError(null);
    try {
      setXSession(await window.api.setXSession(next));
      void refreshXSessionInfo();
    } catch (cause: unknown) {
      setXSessionError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function chooseXCookiesFile() {
    if (!xSession) return;
    setXSessionError(null);
    try {
      const path = await window.api.pickXCookiesFile();
      if (!path) return;
      await saveXSession({ ...xSession, cookiesPath: path, useForSearch: true });
    } catch (cause: unknown) {
      setXSessionError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function openXLogin() {
    setXSessionError(null);
    setXLoginBusy(true);
    setXLoginNote('A Chrome window opened. Sign in to X there; this panel updates when the session is detected.');
    try {
      const result = await window.api.openXLogin();
      setXSession(await window.api.getXSession());
      await refreshXSessionInfo();
      const expiry = result.authExpiresAt ? new Date(result.authExpiresAt).toLocaleDateString() : null;
      setXLoginNote(`X session saved (${result.cookieCount} cookies${expiry ? `, valid to ${expiry}` : ''}).`);
    } catch (cause: unknown) {
      setXLoginNote(null);
      setXSessionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setXLoginBusy(false);
    }
  }

  async function clearXSession() {
    setXSessionError(null);
    try {
      setXSession(await window.api.clearXSession());
      setXSessionInfo(null);
      setXLoginNote('X session cleared.');
    } catch (cause: unknown) {
      setXSessionError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function saveXApiToken(token: string) {
    setXSessionError(null);
    try {
      await window.api.setXApiToken(token);
      setXApiStatus(await window.api.getXApiStatus());
      setXApiDraft('');
    } catch (cause: unknown) {
      setXSessionError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !query.trim()) return;
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      setResult(await window.api.searchVideos({ platform: scope, query, limit: 20 }));
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const sources = result?.sources ?? [];
  const failedSources = sources.filter((source) => source.error);
  const hasIndexed = sources.some((source) => source.method === 'web-index');
  const xStatus = (() => {
    if (!xSession?.cookiesPath || !xSessionInfo) return null;
    if (!xSessionInfo.exists) return { text: 'file missing — sign in again', warn: true };
    if (xSessionInfo.expired) return { text: 'session expired — sign in again', warn: true };
    if (xSessionInfo.authExpiresAt) {
      return { text: `signed in · renew by ${new Date(xSessionInfo.authExpiresAt).toLocaleDateString()}`, warn: false };
    }
    return { text: 'signed in', warn: false };
  })();

  return (
    <section className="w-full max-w-2xl mt-6 rounded-2xl border border-white/10 bg-[#1c1c1e] p-4" aria-label="Video search">
      <h2 className="text-sm font-semibold text-gray-200 mb-3">Search videos</h2>
      <form onSubmit={submit} className="flex flex-wrap gap-2">
        <select aria-label="Search platform" value={scope} disabled={busy}
          onChange={(event) => { setScope(event.target.value as VideoSearchScope); setResult(null); setError(null); }}
          className="rounded-lg bg-[#0d0d0d] border border-white/15 px-3 py-2 text-sm">
          <option value="all">All sites (integrated)</option>
          {VIDEO_SEARCH_PLATFORM_IDS.map((id) => <option key={id} value={id}>{VIDEO_SEARCH_SITES[id].name}</option>)}
        </select>
        <input aria-label="Video search keyword" placeholder="Enter a keyword" value={query}
          onChange={(event) => setQuery(event.target.value)} disabled={busy}
          className="min-w-32 flex-1 rounded-lg bg-[#0d0d0d] border border-white/15 px-3 py-2 text-sm focus:outline-blue-500" />
        <button type="submit" disabled={busy || !query.trim()} className="flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm disabled:opacity-50">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />} Search
        </button>
      </form>
      {showXSession && xSession && (
        <div className="mt-3 rounded-lg border border-white/10 bg-black/20 p-2 text-xs text-gray-400">
          <label className="flex items-center gap-2 text-gray-300">
            <input type="checkbox" checked={xSession.useForSearch}
              onChange={(event) => { void saveXSession({ ...xSession, useForSearch: event.target.checked }); }}
              disabled={!xSession.cookiesPath} />
            Use my X session for X search (native results)
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => { void openXLogin(); }} disabled={xLoginBusy}
              className="flex items-center gap-2 rounded bg-blue-600 px-2 py-1 text-white hover:bg-blue-500 disabled:opacity-50">
              {xLoginBusy ? <Loader2 size={12} className="animate-spin" /> : null}
              Sign in to X
            </button>
            <button type="button" onClick={() => { void chooseXCookiesFile(); }}
              className="rounded bg-white/10 px-2 py-1 text-gray-200 hover:bg-white/20">
              {xSession.cookiesPath ? 'Change cookies.txt' : 'Use cookies.txt'}
            </button>
            {xSession.cookiesPath && (
              <button type="button" onClick={() => { void clearXSession(); }}
                className="rounded bg-white/5 px-2 py-1 text-gray-400 hover:bg-white/10">Clear</button>
            )}
            <span className={`truncate ${xStatus?.warn ? 'text-amber-300' : 'text-gray-500'}`}>
              {xSession.cookiesPath ? xSession.cookiesPath.split(/[\\/]/).pop() : 'No X session'}
              {xStatus ? ` · ${xStatus.text}` : ''}
            </span>
          </div>
          {xLoginNote && <p className="mt-1 text-gray-400">{xLoginNote}</p>}
          <p className="mt-1 text-gray-500">
            Anonymous search falls back to public indexes. A session gives real X results, but X may limit automated collection and your account could be affected — use a dedicated account.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="password"
              aria-label="X API bearer token"
              placeholder={xApiStatus?.configured ? 'X API token configured' : 'Optional X API v2 bearer token'}
              value={xApiDraft}
              onChange={(event) => setXApiDraft(event.target.value)}
              className="min-w-40 flex-1 rounded bg-[#0d0d0d] border border-white/15 px-2 py-1 text-gray-200" />
            <button type="button" disabled={!xApiDraft.trim()}
              onClick={() => { void saveXApiToken(xApiDraft.trim()); }}
              className="rounded bg-white/10 px-2 py-1 text-gray-200 hover:bg-white/20 disabled:opacity-50">
              Save token
            </button>
            {xApiStatus?.configured && (
              <button type="button" onClick={() => { void saveXApiToken(''); }}
                className="rounded bg-white/5 px-2 py-1 text-gray-400 hover:bg-white/10">Clear</button>
            )}
            <span className="text-gray-500">
              {xApiStatus?.configured
                ? `Exact X results via API (${xApiStatus.source === 'env' ? 'environment' : 'stored token'})`
                : 'API not configured'}
            </span>
          </div>
          {xSessionError && <p role="alert" className="mt-1 text-amber-300">{xSessionError}</p>}
        </div>
      )}
      <div aria-live="polite" className="mt-3 text-sm">
        {busy && <p className="text-gray-400">Searching…</p>}
        {error && <p role="alert" className="text-amber-300">{error}</p>}
        {result && <>
          {result.error
            ? <p role="alert" className="text-amber-300">{result.error}</p>
            : result.videos.length > 0
              ? <p className="text-gray-400">{result.videos.length} results · add videos to your download queue</p>
              : <p className="text-gray-400">No videos found.</p>}
          {sources.length > 0 && (
            <details className="mt-2 text-xs">
              <summary className={`cursor-pointer ${failedSources.length ? 'text-amber-300' : 'text-gray-400'}`}>
                Search sources ({sources.length}) · {failedSources.length} failed
              </summary>
              <ul className="mt-2 space-y-1" aria-label="Search source status">
                {sources.map((source) => (
                  <li key={source.platform} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-gray-400">
                    <span className="rounded bg-white/10 px-1.5 py-0.5 font-medium text-gray-200">{VIDEO_SEARCH_SITES[source.platform].name}</span>
                    <span className="rounded bg-white/5 px-1.5 py-0.5 uppercase tracking-wide text-gray-500">{methodLabel(source.method)}</span>
                    {source.error
                      ? <span className="inline-flex items-center gap-1 text-amber-300"><AlertTriangle size={12} />{source.error}</span>
                      : <span>{source.count} result{source.count === 1 ? '' : 's'}</span>}
                    {source.nativeError && (
                      <span className="inline-flex items-center gap-1 text-amber-300" title={source.nativeError}>
                        <AlertTriangle size={12} />native unavailable
                      </span>
                    )}
                    {safeExternalHref(source.searchUrl) && (
                      <a href={safeExternalHref(source.searchUrl)} target="_blank" rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-blue-400 underline">
                        {source.method === 'web-index' ? 'index search' : 'site search'}<ExternalLink size={11} />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {hasIndexed && (
            <p className="mt-2 text-xs text-gray-500">
              Public indexes can miss videos or require verification. Indexed videos may need a site session or be unavailable for download.
            </p>
          )}
          <ul className="mt-3 max-h-96 overflow-y-auto space-y-2">
            {result.videos.map((video) => {
              const queued = queuedUrls.has(video.originalUrl ?? '');
              return <li key={`${video.platform}:${video.originalUrl}`} className="flex items-center gap-3 rounded-lg bg-black/20 p-2">
                {video.thumbnail && <img src={video.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-12 w-20 rounded object-cover" />}
                <div className="min-w-0 flex-1">
                  {safeExternalHref(video.originalUrl)
                    ? <a href={safeExternalHref(video.originalUrl)} target="_blank" rel="noopener noreferrer" className="block truncate text-gray-200 hover:text-blue-300">{video.title}</a>
                    : <span className="block truncate text-gray-200">{video.title}</span>}
                  <p className="text-xs text-gray-500 truncate">
                    <span className="mr-1 rounded bg-white/10 px-1 py-0.5 text-gray-300">{VIDEO_SEARCH_SITES[video.platform].name} · {methodLabel(video.searchMethod)}</span>
                    {video.uploader}{video.duration > 0 ? ` · ${Math.floor(video.duration / 60)}:${String(Math.floor(video.duration % 60)).padStart(2, '0')}` : ''}
                  </p>
                </div>
                <button type="button" disabled={disabled || queued || !video.originalUrl} onClick={() => onAdd(video)} aria-label={`Add ${video.title} to queue`}
                  className="flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 text-xs disabled:opacity-40">
                  <Plus size={14} />{queued ? 'Added' : 'Add'}
                </button>
              </li>;
            })}
          </ul>
        </>}
      </div>
    </section>
  );
}
