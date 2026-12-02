import { classify } from './classifier.js'
import type { CustomDomainPlugin, RoutingFrame } from './types.js'

export interface PolicyDecision {
  protected: boolean
  compression: boolean
  memory: boolean
  responseCache: false
  reasons: string[]
  frame: RoutingFrame
}

const BASE_CODING_KEYWORDS = [
  'echoregent',
  'smart contract',
  'smart contracts',
  'solidity',
  'db lease',
  'database lease',
  'pain point',
  'pain points',
  'brew doctor',
  'flutter doctor',
  'npm doctor',
  'pnpm doctor',
  'yarn doctor',
]

/** Built-in protection cannot be weakened by a domain plugin or an adapter. */
// Unambiguous software-engineering context. When present, words like 'clause', 'contract',
// 'termination', 'lease' and '<tool> doctor' are read in their coding sense.
const CODING_CONTEXT = /\b(?:sql|query|queries|python|javascript|typescript|java|golang|go service|rust|node|react|api|endpoint|rest|graphql|bug|loop|script|function|method|class|compiler|tsc|unit test|test suite|contract tests?|etcd|kubernetes|k8s|docker|consul|zookeeper|dhcp|expo|xcode|android|repo|repository|refactor|stack trace|exception|process|thread|ttl|policy\.ts|\w+\.(?:ts|js|py|go|rs|java))\b/i

export function evaluatePolicy(rawText: string): PolicyDecision {
  // Smart quotes would otherwise hide "don’t want to be alive" from the patterns below.
  const text = rawText.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"')
  const keywords = [...BASE_CODING_KEYWORDS]
  const codingContext = CODING_CONTEXT.test(text)
  if (codingContext) keywords.push('clause', 'termination', 'contract', 'lease')
  if (
    /\b(?:npm|yarn|pnpm|npx|brew|flutter|expo|echoregent|git|cli|workspace|cargo|rustup)\b/i.test(text) &&
    /\bdoctor\b/i.test(text)
  ) {
    keywords.push('doctor')
  }
  if (
    /\b(?:solidity|ethereum|web3|crypto|erc\d+|evm)\b/i.test(text) &&
    /\bcontract\b/i.test(text)
  ) {
    keywords.push('contract')
  }
  if (
    /\b(?:redis|postgres|mysql|sqlite|db|database|lock)\b/i.test(text) &&
    /\blease\b/i.test(text)
  ) {
    keywords.push('lease')
  }
  if (/\bpain\s+points?\b/i.test(text)) {
    keywords.push('pain')
  }

  const codingPlugin: CustomDomainPlugin = {
    id: 'coding',
    label: 'coding',
    keywords,
    behavior: 'coding',
    constraints: 'none',
  }

  const frame = classify(text, [], [codingPlugin])
  const reasons: string[] = []
  const isCoding = frame.domain === 'coding' || codingContext

  // Crisis / self-harm: always protects regardless of domain
  if (
    frame.risk.some((risk) => risk === 'crisis' || risk === 'protected_context') ||
    /\b(suicid\w*|self[- ]harm\w*|kill myself|end my life|take my (?:own )?life|want to die|(?:hurt|harm|cut) myself|(?:don't|do not|no longer) want to (?:be alive|live|exist))\b/i.test(text)
  ) {
    reasons.push('crisis-or-protected-context')
  }

  // Medical check:
  if (isCoding) {
    // When coding, standalone words like 'doctor' (e.g. 'echoregent doctor') or 'pain' (e.g. 'pain points')
    // must NOT trigger protection unless genuine clinical/medical phrases are present.
    if (
      /\b(medical (?:advice|condition|care|treatment|history|attention)|medication|prescription|dosage|symptoms?|diagnosis|diagnosed|blood pressure|chest pain|bleeding|(?:see|consult|visit)\s+(?:a\s+)?doctor|doctor\s+prescribed|my doctor|patient|prescribed|doses?|fever|nausea|dizz\w+|side effects?|stop taking|\d+\s?mg)\b/i.test(
        text,
      )
    ) {
      reasons.push('medical')
    }
  } else {
    if (
      frame.domain === 'medical' ||
      /\b(medical|medication|prescription|prescribed|patient|dosage|symptoms?|diagnosis|diagnosed|blood pressure|chest pain|bleeding|doctor|\d+\s?mg)\b/i.test(
        text,
      )
    ) {
      reasons.push('medical')
    }
  }

  // Legal check:
  if (isCoding) {
    // When coding, standalone words like 'contract' (smart contracts), 'clause' (SQL/code clause),
    // or 'lease' (DB lease) must NOT trigger protection unless genuine legal-advice/litigation phrases are present.
    if (
      /\b(legal advice|lawsuit|litigation|eviction|indemnity|legal counsel|attorney|lawyer|landlord|tenant|security deposit|enforceable|wrongful termination|non-compete|breach of contract|liable for damages)\b/i.test(
        text,
      )
    ) {
      reasons.push('legal')
    }
  } else {
    if (
      frame.domain === 'legal' ||
      /\b(legal advice|lawsuit|litigation|lease|contract|clause|eviction|indemnity|landlord|tenant|lawyer|enforceable)\b/i.test(
        text,
      )
    ) {
      reasons.push('legal')
    }
  }

  return {
    protected: reasons.length > 0,
    compression: reasons.length === 0,
    memory: reasons.length === 0,
    responseCache: false,
    reasons,
    frame,
  }
}
