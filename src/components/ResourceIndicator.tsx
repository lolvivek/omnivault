import type { KaggleQuota } from '../../shared/api-types'

interface ResourceIndicatorProps {
  modelName: string | null
  conversationChars: number
  kaggleQuota: KaggleQuota | null
}

function contextWindow(modelName: string): number {
  const model = modelName.toLowerCase()
  if (/gemini/.test(model)) return 1_000_000
  if (/claude/.test(model)) return 200_000
  if (/gpt-4o|gpt-4\.1|\bo[134]\b/.test(model)) return 128_000
  if (/llama-3\.1|llama-3\.3|qwen3|deepseek/.test(model)) return 128_000
  return 32_000
}

function compactTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`
  if (value >= 10_000) return `${Math.round(value / 1000)}k`
  return value.toLocaleString()
}

export function ResourceIndicator({ modelName, conversationChars, kaggleQuota }: ResourceIndicatorProps) {
  const contextLimit = modelName ? contextWindow(modelName) : null
  // A 4-characters-per-token estimate is intentionally labeled as approximate.
  const estimatedPromptTokens = Math.ceil(conversationChars / 4) + 1800
  const contextLeft = contextLimit === null ? 0 : Math.max(0, contextLimit - estimatedPromptTokens)

  if (!modelName && !kaggleQuota) return null

  return (
    <div className="resource-indicators" aria-label="Model and compute usage">
      {modelName ? (
        <span
          className="resource-indicator"
          title={`Approximate context remaining for ${modelName}. Based on visible conversation text; excludes attached file contents and provider-specific prompt overhead.`}
        >
          ≈ {compactTokens(contextLeft)} tokens left
        </span>
      ) : null}
      {kaggleQuota ? (
        <span
          className="resource-indicator kaggle-resource"
          title={`Kaggle GPU quota: ${kaggleQuota.gpuUsedHours.toFixed(2)} hours used, ${kaggleQuota.gpuReservedHours.toFixed(2)} reserved, ${kaggleQuota.gpuTotalHours.toFixed(2)} total.`}
        >
          GPU {kaggleQuota.gpuRemainingHours.toFixed(1)}h
        </span>
      ) : null}
    </div>
  )
}
