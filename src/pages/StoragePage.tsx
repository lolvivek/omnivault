import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  StorageAccount,
  StorageProviderId,
  StorageProvidersResponse,
  StorageTransfer,
  UnifiedFile,
} from '../../shared/storage-types'
import { STORAGE_PROVIDERS, storageProviderLabel } from '../../shared/storage-types'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import {
  beginStorageConnection,
  browseStorage,
  cancelStorageTransfer,
  createStorageFolder,
  createStorageTransfer,
  deleteStorageFile,
  disconnectStorageAccount,
  fileKind,
  formatBytes,
  listStorageAccounts,
  listStorageProviders,
  listStorageTransfers,
  refreshStorageUsage,
  renameStorageFile,
  saveStorageFile,
  searchStorageIndex,
  syncStorageAccount,
  uploadStorageFile,
} from '../lib/storage-engine'

type KindFilter = 'all' | 'folder' | 'image' | 'video' | 'document'
type SortKey = 'name' | 'size' | 'date'

const KIND_FILTERS: Array<{ id: KindFilter; label: string }> = [
  { id: 'all', label: 'All files' },
  { id: 'folder', label: 'Folders' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Videos' },
  { id: 'document', label: 'Documents' },
]

interface Crumb {
  id: string | null
  name: string
}

function accountLabel(account: StorageAccount): string {
  return account.accountEmail ?? account.accountName ?? storageProviderLabel(account.provider)
}

export function StoragePage() {
  const { session } = useAuth()
  const token = session?.access_token

  const [providers, setProviders] = useState<StorageProvidersResponse | null>(null)
  const [accounts, setAccounts] = useState<StorageAccount[]>([])
  const [schemaReady, setSchemaReady] = useState(true)
  const [activeAccount, setActiveAccount] = useState('all')
  const [crumbs, setCrumbs] = useState<Crumb[]>([{ id: null, name: 'Home' }])
  const [files, setFiles] = useState<UnifiedFile[]>([])
  const [indexEntries, setIndexEntries] = useState<UnifiedFile[]>([])
  const [indexed, setIndexed] = useState(false)
  const [nextPageToken, setNextPageToken] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [filter, setFilter] = useState<KindFilter>('all')
  const [sort, setSort] = useState<SortKey>('name')
  const [view, setView] = useState<'list' | 'grid'>('list')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [transfers, setTransfers] = useState<StorageTransfer[]>([])
  const [transferFor, setTransferFor] = useState<UnifiedFile | null>(null)
  const [transferTarget, setTransferTarget] = useState('')
  const [transferMode, setTransferMode] = useState<'copy' | 'move'>('copy')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const uploadRef = useRef<HTMLInputElement>(null)

  const folderId = crumbs[crumbs.length - 1]?.id ?? null
  const currentAccount = accounts.find((account) => account.id === activeAccount) ?? null

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search.trim()), 300)
    return () => clearTimeout(timer)
  }, [search])

  const loadAccounts = useCallback(async () => {
    if (!token) return
    const [providerList, accountList] = await Promise.all([
      listStorageProviders(token),
      listStorageAccounts(token),
    ])
    setProviders(providerList)
    setAccounts(accountList.accounts)
    setSchemaReady(accountList.schemaReady)
    setActiveAccount((current) => {
      if (current !== 'all' && !accountList.accounts.some((account) => account.id === current)) {
        return 'all'
      }
      return current
    })
  }, [token])

  useEffect(() => {
    if (!token) return
    void loadAccounts().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : 'Storage could not be loaded.')
      setLoading(false)
    })
  }, [loadAccounts, token])

  const loadTransfers = useCallback(async () => {
    if (!token) return
    try {
      const body = await listStorageTransfers(token)
      setTransfers(body.transfers)
    } catch {
      setTransfers([])
    }
  }, [token])

  useEffect(() => {
    void loadTransfers()
  }, [loadTransfers])

  // Listing: a single account browses live; "All accounts" reads the metadata
  // index, which is why it is labelled as the synced view.
  useEffect(() => {
    if (!token) return
    let cancelled = false
    setLoading(true)
    setError(null)

    const run = async () => {
      if (activeAccount === 'all') {
        const body = await searchStorageIndex(token, debounced, 100)
        if (cancelled) return
        setIndexEntries(
          body.entries.map((entry) => ({
            accountId: entry.accountId,
            provider: entry.provider,
            id: entry.id,
            name: entry.name,
            mimeType: entry.mimeType,
            sizeBytes: entry.sizeBytes,
            isFolder: entry.isFolder,
            modifiedAt: entry.modifiedAt,
            parentId: entry.parentId,
            webUrl: null,
          })),
        )
        setIndexed(body.indexed)
        setFiles([])
        setNextPageToken(null)
        return
      }

      const body = await browseStorage(token, {
        accountId: activeAccount,
        folderId,
        search: debounced.length > 0 ? debounced : null,
      })
      if (cancelled) return
      setFiles(body.files)
      setNextPageToken(body.nextPageToken)
      setIndexEntries([])
    }

    void run()
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : 'This folder could not be listed.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [activeAccount, debounced, folderId, token])

  function selectAccount(accountId: string): void {
    setActiveAccount(accountId)
    setCrumbs([{ id: null, name: 'Home' }])
    setSelected(new Set())
  }

  async function connect(provider: StorageProviderId): Promise<void> {
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      const body = await beginStorageConnection(token, provider)
      // A full navigation, so the provider's own consent screen is in charge.
      window.location.assign(body.authorizeUrl)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The connection could not be started.')
      setBusy(false)
    }
  }

  async function disconnect(account: StorageAccount): Promise<void> {
    if (!token) return
    if (
      !window.confirm(
        `Disconnect ${accountLabel(account)}? OmniVault deletes its encrypted token. Files stay in ${storageProviderLabel(account.provider)}.`,
      )
    ) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await disconnectStorageAccount(token, account.id)
      setNotice('Account disconnected. Its encrypted token was removed.')
      await loadAccounts()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The account could not be disconnected.')
    } finally {
      setBusy(false)
    }
  }

  async function sync(account: StorageAccount): Promise<void> {
    if (!token) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await syncStorageAccount(token, account.id)
      setNotice(
        `Synced ${storageProviderLabel(account.provider)}: ${result.upserted} updated, ${result.deleted} removed.`,
      )
      await loadAccounts()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The account could not be synced.')
    } finally {
      setBusy(false)
    }
  }

  async function refreshQuota(account: StorageAccount): Promise<void> {
    if (!token) return
    setBusy(true)
    try {
      await refreshStorageUsage(token, account.id)
      await loadAccounts()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The quota could not be read.')
    } finally {
      setBusy(false)
    }
  }

  async function download(file: UnifiedFile): Promise<void> {
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      await saveStorageFile(token, { accountId: file.accountId, fileId: file.id, name: file.name })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The file could not be downloaded.')
    } finally {
      setBusy(false)
    }
  }

  async function rename(file: UnifiedFile): Promise<void> {
    if (!token) return
    const name = window.prompt('New name', file.name)
    if (!name || name.trim() === file.name) return
    setBusy(true)
    setError(null)
    try {
      await renameStorageFile(token, { accountId: file.accountId, fileId: file.id, name: name.trim() })
      setNotice('Renamed in the provider.')
      await reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The file could not be renamed.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(file: UnifiedFile): Promise<void> {
    if (!token) return
    if (!window.confirm(`Delete "${file.name}" from ${storageProviderLabel(file.provider)}?`)) return
    setBusy(true)
    setError(null)
    try {
      await deleteStorageFile(token, { accountId: file.accountId, fileId: file.id })
      setNotice(`Deleted "${file.name}".`)
      setSelected(new Set())
      await reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The file could not be deleted.')
    } finally {
      setBusy(false)
    }
  }

  async function removeSelected(): Promise<void> {
    if (!token || selected.size === 0) return
    if (!window.confirm(`Delete ${selected.size} selected item(s)?`)) return

    const targets = visible.filter((file) => selected.has(`${file.accountId}:${file.id}`))
    setBusy(true)
    setError(null)
    const failures: string[] = []
    for (const file of targets) {
      try {
        await deleteStorageFile(token, { accountId: file.accountId, fileId: file.id })
      } catch (cause) {
        failures.push(`${file.name}: ${cause instanceof Error ? cause.message : 'failed'}`)
      }
    }
    setSelected(new Set())
    if (failures.length > 0) setError(`${failures.length} item(s) could not be deleted. ${failures[0]}`)
    else setNotice(`Deleted ${targets.length} item(s).`)
    await reload()
    setBusy(false)
  }

  async function makeFolder(): Promise<void> {
    if (!token || activeAccount === 'all') return
    const name = window.prompt('Folder name')
    if (!name || name.trim().length === 0) return
    setBusy(true)
    setError(null)
    try {
      await createStorageFolder(token, {
        accountId: activeAccount,
        name: name.trim(),
        parentId: folderId,
      })
      setNotice(`Created "${name.trim()}".`)
      await reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The folder could not be created.')
    } finally {
      setBusy(false)
    }
  }

  async function upload(fileList: FileList | null): Promise<void> {
    if (!token || !fileList || fileList.length === 0 || activeAccount === 'all') return
    setBusy(true)
    setError(null)
    const failures: string[] = []
    for (const file of Array.from(fileList)) {
      try {
        await uploadStorageFile(token, { accountId: activeAccount, parentId: folderId, file })
      } catch (cause) {
        failures.push(`${file.name}: ${cause instanceof Error ? cause.message : 'failed'}`)
      }
    }
    if (failures.length > 0) setError(failures[0])
    else setNotice(`Uploaded ${fileList.length} file(s).`)
    if (uploadRef.current) uploadRef.current.value = ''
    await reload()
    setBusy(false)
  }

  async function runTransfer(): Promise<void> {
    if (!token || !transferFor || transferTarget.length === 0) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const body = await createStorageTransfer(token, {
        sourceAccountId: transferFor.accountId,
        sourceFileId: transferFor.id,
        destinationAccountId: transferTarget,
        mode: transferMode,
      })
      setNotice(
        body.transfer.status === 'completed'
          ? `${transferMode === 'move' ? 'Moved' : 'Copied'} "${transferFor.name}" and verified the copy.`
          : `Transfer is ${body.transfer.status}.`,
      )
      setTransferFor(null)
      await Promise.all([loadTransfers(), reload()])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The transfer failed.')
      await loadTransfers()
    } finally {
      setBusy(false)
    }
  }

  async function cancelTransfer(transfer: StorageTransfer): Promise<void> {
    if (!token) return
    try {
      await cancelStorageTransfer(token, transfer.id)
      await loadTransfers()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The transfer could not be cancelled.')
    }
  }

  async function reload(): Promise<void> {
    if (!token) return
    if (activeAccount === 'all') {
      const body = await searchStorageIndex(token, debounced, 100)
      setIndexEntries(
        body.entries.map((entry) => ({
          accountId: entry.accountId,
          provider: entry.provider,
          id: entry.id,
          name: entry.name,
          mimeType: entry.mimeType,
          sizeBytes: entry.sizeBytes,
          isFolder: entry.isFolder,
          modifiedAt: entry.modifiedAt,
          parentId: entry.parentId,
          webUrl: null,
        })),
      )
      setIndexed(body.indexed)
      return
    }
    const body = await browseStorage(token, {
      accountId: activeAccount,
      folderId,
      search: debounced.length > 0 ? debounced : null,
    })
    setFiles(body.files)
    setNextPageToken(body.nextPageToken)
  }

  function open(file: UnifiedFile): void {
    if (!file.isFolder) {
      void download(file)
      return
    }
    setActiveAccount(file.accountId)
    setCrumbs((current) => [...current, { id: file.id, name: file.name }])
    setSelected(new Set())
  }

  function toggle(file: UnifiedFile): void {
    const key = `${file.accountId}:${file.id}`
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const source = activeAccount === 'all' ? indexEntries : files
  const visible = source
    .filter((file) => (filter === 'all' ? true : fileKind(file) === filter))
    .slice()
    .sort((left, right) => {
      if (left.isFolder !== right.isFolder) return left.isFolder ? -1 : 1
      if (sort === 'size') return (right.sizeBytes ?? 0) - (left.sizeBytes ?? 0)
      if (sort === 'date') return (right.modifiedAt ?? '').localeCompare(left.modifiedAt ?? '')
      return left.name.localeCompare(right.name)
    })

  const connectedProviders = new Set(accounts.map((account) => account.provider))
  const missingProviders = STORAGE_PROVIDERS.filter((provider) => !connectedProviders.has(provider.id))

  return (
    <AppShell title="Storage" back>
      <div className="settings-page storage-page">
        <section>
          <p className="eyebrow">Unified storage</p>
          <h1>All your clouds, one explorer</h1>
          <p className="muted">
            OmniVault reads and manages files where they already live. Your bytes stay in Google Drive,
            Dropbox and OneDrive — only account metadata is kept here.
          </p>
        </section>

        {!schemaReady ? (
          <p className="error app-banner" role="alert">
            The storage tables are missing. Run the files in <code>supabase/migrations/</code> in filename
            order, then reload this page.
          </p>
        ) : null}
        {notice ? (
          <p className="success small" role="status">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p className="error small" role="alert">
            {error}
          </p>
        ) : null}

        <section className="storage-accounts" aria-label="Connected accounts">
          {accounts.map((account) => {
            const percent =
              account.totalBytes && account.usedBytes !== null
                ? Math.min(100, (account.usedBytes / account.totalBytes) * 100)
                : null
            return (
              <article
                className={
                  account.id === activeAccount ? 'card storage-account active' : 'card storage-account'
                }
                key={account.id}
              >
                <div className="storage-account-head">
                  <div>
                    <h2>{storageProviderLabel(account.provider)}</h2>
                    <p className="muted smaller">{accountLabel(account)}</p>
                  </div>
                  <span className={`pill ${account.status === 'connected' ? 'ok' : 'warn'}`}>
                    {account.status}
                  </span>
                </div>

                <div className="storage-quota">
                  <div className="storage-quota-line">
                    <strong>{formatBytes(account.usedBytes)}</strong>
                    <span className="muted smaller">
                      {account.totalBytes === null
                        ? 'of an unreported quota'
                        : `of ${formatBytes(account.totalBytes)}`}
                    </span>
                  </div>
                  <div
                    className="quota-track"
                    role="progressbar"
                    aria-valuenow={percent ?? 0}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${storageProviderLabel(account.provider)} storage used`}
                  >
                    <span style={{ width: `${percent ?? 0}%` }} />
                  </div>
                  <p className="muted smaller">
                    {account.lastSyncedAt
                      ? `Last sync ${new Date(account.lastSyncedAt).toLocaleString()}`
                      : 'Never synced'}
                  </p>
                </div>

                {account.lastError ? <p className="error smaller">{account.lastError}</p> : null}

                <div className="actions">
                  <button type="button" className="secondary" onClick={() => selectAccount(account.id)}>
                    Browse
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void sync(account)}
                  >
                    Sync
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy}
                    onClick={() => void refreshQuota(account)}
                  >
                    Quota
                  </button>
                  <button
                    type="button"
                    className="ghost danger"
                    disabled={busy}
                    onClick={() => void disconnect(account)}
                  >
                    Disconnect
                  </button>
                </div>
              </article>
            )
          })}

          {missingProviders.map((provider) => {
            const configured = providers?.providers.find((item) => item.id === provider.id)?.configured
            return (
              <article className="card storage-account" key={provider.id}>
                <div className="storage-account-head">
                  <div>
                    <h2>{provider.label}</h2>
                    <p className="muted smaller">{provider.detail}</p>
                  </div>
                  <span className="pill">Not connected</span>
                </div>
                <p className="muted smaller">
                  {configured
                    ? 'You will be sent to the provider to approve access, then returned here.'
                    : 'The platform owner has not registered this app yet, so the button is disabled.'}
                </p>
                <div className="actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={!configured || busy}
                    onClick={() => void connect(provider.id)}
                  >
                    Connect {provider.label}
                  </button>
                </div>
              </article>
            )
          })}
        </section>

        {providers && providers.redirectUri ? (
          <p className="muted smaller">
            Callback registered with each provider: <code>{providers.redirectUri}</code>
          </p>
        ) : (
          <p className="muted smaller">
            APP_ORIGIN is not set on the server, so connections cannot be started yet.
          </p>
        )}

        <section className="card storage-explorer" aria-label="File explorer">
          <div className="storage-toolbar">
            <div className="storage-tabs" role="tablist" aria-label="Account">
              <button
                type="button"
                role="tab"
                aria-selected={activeAccount === 'all'}
                className={activeAccount === 'all' ? 'filter-chip active' : 'filter-chip'}
                onClick={() => selectAccount('all')}
              >
                All accounts
              </button>
              {accounts.map((account) => (
                <button
                  type="button"
                  role="tab"
                  key={account.id}
                  aria-selected={activeAccount === account.id}
                  className={activeAccount === account.id ? 'filter-chip active' : 'filter-chip'}
                  onClick={() => selectAccount(account.id)}
                >
                  {storageProviderLabel(account.provider)}
                </button>
              ))}
            </div>

            <div className="storage-toolbar-actions">
              <input
                type="search"
                value={search}
                placeholder={activeAccount === 'all' ? 'Search synced files' : 'Search this account'}
                aria-label="Search files"
                maxLength={60}
                onChange={(event) => setSearch(event.target.value)}
              />
              <button
                type="button"
                className="secondary"
                aria-pressed={view === 'grid'}
                onClick={() => setView(view === 'list' ? 'grid' : 'list')}
              >
                {view === 'list' ? 'Grid' : 'List'}
              </button>
            </div>
          </div>

          {activeAccount !== 'all' ? (
            <div className="storage-path">
              <nav aria-label="Breadcrumb" className="crumbs">
                {crumbs.map((crumb, index) => (
                  <button
                    type="button"
                    key={`${crumb.id ?? 'root'}-${index}`}
                    className="crumb"
                    onClick={() => setCrumbs((current) => current.slice(0, index + 1))}
                  >
                    {crumb.name}
                  </button>
                ))}
              </nav>
              <div className="actions">
                <button type="button" className="secondary" disabled={busy} onClick={() => void makeFolder()}>
                  New folder
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => uploadRef.current?.click()}
                >
                  Upload
                </button>
                <input
                  ref={uploadRef}
                  type="file"
                  multiple
                  className="visually-hidden"
                  onChange={(event) => void upload(event.target.files)}
                />
              </div>
            </div>
          ) : (
            <p className="muted smaller">
              {indexed
                ? 'Reading the synced metadata index across every connected account. Press Sync on an account to refresh it.'
                : 'Nothing is indexed yet. Connect an account, press Sync, and its metadata will appear here.'}
            </p>
          )}

          <div className="storage-filters">
            <div className="storage-tabs" role="group" aria-label="File type">
              {KIND_FILTERS.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={filter === item.id}
                  className={filter === item.id ? 'filter-chip active' : 'filter-chip'}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <label className="storage-sort">
              Sort
              <select value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
                <option value="name">Name</option>
                <option value="size">Size</option>
                <option value="date">Modified</option>
              </select>
            </label>
          </div>

          {selected.size > 0 ? (
            <div className="storage-selection">
              <span className="small">{selected.size} selected</span>
              <button
                type="button"
                className="ghost danger"
                disabled={busy}
                onClick={() => void removeSelected()}
              >
                Delete selected
              </button>
              <button type="button" className="ghost" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </div>
          ) : null}

          {loading ? (
            <p className="muted small">Listing files…</p>
          ) : visible.length === 0 ? (
            <p className="muted small">
              {debounced.length > 0 ? 'No files match that search.' : 'This location is empty.'}
            </p>
          ) : (
            <ul className={view === 'grid' ? 'file-grid' : 'file-list'}>
              {visible.map((file) => {
                const key = `${file.accountId}:${file.id}`
                return (
                  <li key={key} className={selected.has(key) ? 'file-row selected' : 'file-row'}>
                    <input
                      type="checkbox"
                      checked={selected.has(key)}
                      onChange={() => toggle(file)}
                      aria-label={`Select ${file.name}`}
                    />
                    <button type="button" className="file-main" onClick={() => open(file)}>
                      <span className={`file-kind kind-${fileKind(file)}`} aria-hidden="true">
                        {file.isFolder ? '▸' : '·'}
                      </span>
                      <span className="file-name">{file.name}</span>
                    </button>
                    <span className="pill provider-badge">{storageProviderLabel(file.provider)}</span>
                    <span className="file-meta muted smaller">{formatBytes(file.sizeBytes)}</span>
                    <span className="file-meta muted smaller">
                      {file.modifiedAt ? new Date(file.modifiedAt).toLocaleDateString() : '—'}
                    </span>
                    <span className="file-actions">
                      {file.isFolder ? null : (
                        <button type="button" className="ghost small" onClick={() => void download(file)}>
                          Download
                        </button>
                      )}
                      <button type="button" className="ghost small" onClick={() => void rename(file)}>
                        Rename
                      </button>
                      {accounts.length > 1 && !file.isFolder ? (
                        <button
                          type="button"
                          className="ghost small"
                          onClick={() => {
                            setTransferFor(file)
                            setTransferTarget(
                              accounts.find((account) => account.id !== file.accountId)?.id ?? '',
                            )
                          }}
                        >
                          Transfer
                        </button>
                      ) : null}
                      <button type="button" className="ghost danger small" onClick={() => void remove(file)}>
                        Delete
                      </button>
                    </span>
                  </li>
                )
              })}
            </ul>
          )}

          {activeAccount !== 'all' && nextPageToken ? (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                if (!token) return
                void browseStorage(token, {
                  accountId: activeAccount,
                  folderId,
                  pageToken: nextPageToken,
                  search: debounced.length > 0 ? debounced : null,
                }).then((body) => {
                  setFiles((current) => [...current, ...body.files])
                  setNextPageToken(body.nextPageToken)
                })
              }}
            >
              Load more
            </button>
          ) : null}
        </section>

        <section className="card storage-transfers" aria-label="Transfers">
          <div className="storage-account-head">
            <div>
              <h2>Transfers</h2>
              <p className="muted smaller">
                Copies are verified before anything is deleted. A transfer runs while this request is open —
                there is no background queue in this deployment.
              </p>
            </div>
            <button type="button" className="ghost" onClick={() => void loadTransfers()}>
              Refresh
            </button>
          </div>

          {transfers.length === 0 ? (
            <p className="muted small">No transfers yet.</p>
          ) : (
            <ul className="transfer-list">
              {transfers.map((transfer) => (
                <li key={transfer.id}>
                  <div>
                    <strong>{transfer.fileName}</strong>
                    <p className="muted smaller">
                      {transfer.mode === 'move' ? 'Move' : 'Copy'} · {formatBytes(transfer.sizeBytes)} ·{' '}
                      {new Date(transfer.createdAt).toLocaleString()}
                    </p>
                    {transfer.error ? <p className="error smaller">{transfer.error}</p> : null}
                  </div>
                  <div className="transfer-progress">
                    <span className={`pill ${transfer.status === 'completed' ? 'ok' : ''}`}>
                      {transfer.status}
                    </span>
                    <div
                      className="quota-track"
                      role="progressbar"
                      aria-valuenow={transfer.progress}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Transfer progress"
                    >
                      <span style={{ width: `${transfer.progress}%` }} />
                    </div>
                    {transfer.status === 'running' || transfer.status === 'verifying' ? (
                      <button
                        type="button"
                        className="ghost danger small"
                        onClick={() => void cancelTransfer(transfer)}
                      >
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {currentAccount ? (
          <p className="muted smaller">
            Browsing {accountLabel(currentAccount)} from {storageProviderLabel(currentAccount.provider)}.
            Files remain there; OmniVault is not a storage provider.
          </p>
        ) : null}
      </div>

      {transferFor ? (
        <div className="storage-modal" role="dialog" aria-modal="true" aria-label="Transfer file">
          <div className="card">
            <h2>Transfer “{transferFor.name}”</h2>
            <p className="muted smaller">
              The destination copy is read back and compared before a move deletes the original.
            </p>
            <label>
              Destination account
              <select value={transferTarget} onChange={(event) => setTransferTarget(event.target.value)}>
                {accounts
                  .filter((account) => account.id !== transferFor.accountId)
                  .map((account) => (
                    <option key={account.id} value={account.id}>
                      {storageProviderLabel(account.provider)} — {accountLabel(account)}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Mode
              <select
                value={transferMode}
                onChange={(event) => setTransferMode(event.target.value as 'copy' | 'move')}
              >
                <option value="copy">Copy (keep original)</option>
                <option value="move">Move (delete original after verification)</option>
              </select>
            </label>
            <div className="actions">
              <button type="button" className="primary" disabled={busy} onClick={() => void runTransfer()}>
                {busy ? 'Transferring…' : 'Start transfer'}
              </button>
              <button type="button" className="ghost" onClick={() => setTransferFor(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  )
}
