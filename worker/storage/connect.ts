import type { StorageProviderId } from '../../shared/storage-types'
import { providerFor } from './manager'
import type { ProviderIdentity, ProviderUsage } from './types'

/**
 * Reads who the new connection belongs to — and the quota, when the provider
 * reports one — in a single step after the token exchange.
 *
 * A failure here fails the connection: storing a token whose account identity
 * is unknown would leave the user with a connection they cannot recognise.
 */
export async function discoverAccount(
  provider: StorageProviderId,
  accessToken: string,
): Promise<ProviderIdentity & ProviderUsage> {
  const adapter = providerFor(provider)
  const ctx = { accessToken }

  const identity = await adapter.getIdentity(ctx)

  // Quota is best effort: a provider that will not answer must not block the
  // connection, and the value stays null rather than becoming zero.
  let usage: ProviderUsage
  try {
    usage = await adapter.getUsage(ctx)
  } catch {
    usage = { usedBytes: null, totalBytes: null }
  }

  return {
    accountId: identity.accountId,
    accountEmail: identity.accountEmail,
    accountName: identity.accountName,
    usedBytes: usage.usedBytes,
    totalBytes: usage.totalBytes,
  }
}
