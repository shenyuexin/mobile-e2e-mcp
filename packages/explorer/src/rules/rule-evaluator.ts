import { matchesRuleCriteria } from "./rule-matcher.js";
import type { ExplorerRuleRegistry } from "./rule-registry.js";
import type {
	ExplorerRuleEvaluationInput,
	ExplorerRuleMatchResult,
} from "./rule-types.js";

const PAGE_ACTIONS = new Set(["skip-page", "gate-page", "defer-to-heuristic"]);
const ELEMENT_ACTIONS = new Set(["skip-element", "defer-action"]);

function noMatch(): ExplorerRuleMatchResult {
	return { matched: false };
}

function toMatchResult(
	rule: ExplorerRuleRegistry["rules"][number],
): ExplorerRuleMatchResult {
	return {
		matched: true,
		ruleId: rule.id,
		category: rule.category,
		action: rule.action,
		reason: rule.reason,
		source: rule.source,
		recoveryMethod: rule.recoveryMethod,
		interruptionType: rule.interruptionType,
		supportLevel: rule.supportLevel,
		caveat: rule.caveat,
		sampling: rule.sampling,
	};
}

interface PartitionedRules {
  length: number;
  pageRules: ExplorerRuleRegistry["rules"];
  elementRules: ExplorerRuleRegistry["rules"];
  samplingRules: ExplorerRuleRegistry["rules"];
}

const partitionedRulesCache = new WeakMap<ExplorerRuleRegistry["rules"], PartitionedRules>();

function getPartitionedRules(registry: ExplorerRuleRegistry): PartitionedRules {
  const cached = partitionedRulesCache.get(registry.rules);
  if (cached && cached.length === registry.rules.length) {
    return cached;
  }
  const sorted = [...registry.rules].sort(
    (left, right) => (right.priority ?? 0) - (left.priority ?? 0),
  );
  const pageRules: ExplorerRuleRegistry["rules"] = [];
  const elementRules: ExplorerRuleRegistry["rules"] = [];
  const samplingRules: ExplorerRuleRegistry["rules"] = [];
  for (const rule of sorted) {
    if (rule.enabled === false) continue;
    if (PAGE_ACTIONS.has(rule.action)) pageRules.push(rule);
    else if (ELEMENT_ACTIONS.has(rule.action)) elementRules.push(rule);
    else if (rule.action === "sample-children") samplingRules.push(rule);
  }
  const partitioned: PartitionedRules = {
    length: registry.rules.length,
    pageRules,
    elementRules,
    samplingRules,
  };
  partitionedRulesCache.set(registry.rules, partitioned);
  return partitioned;
}

export function evaluatePageRules(
	registry: ExplorerRuleRegistry,
	input: ExplorerRuleEvaluationInput,
): ExplorerRuleMatchResult {
	for (const rule of getPartitionedRules(registry).pageRules) {
		if (matchesRuleCriteria(rule.match, input)) {
			return toMatchResult(rule);
		}
	}
	return noMatch();
}

export function evaluateElementRules(
	registry: ExplorerRuleRegistry,
	input: ExplorerRuleEvaluationInput,
): ExplorerRuleMatchResult {
	for (const rule of getPartitionedRules(registry).elementRules) {
		if (matchesRuleCriteria(rule.match, input)) {
			return toMatchResult(rule);
		}
	}
	return noMatch();
}

export function evaluateSamplingRules(
	registry: ExplorerRuleRegistry,
	input: ExplorerRuleEvaluationInput,
): ExplorerRuleMatchResult {
	for (const rule of getPartitionedRules(registry).samplingRules) {
		if (matchesRuleCriteria(rule.match, input)) {
			return toMatchResult(rule);
		}
	}
	return noMatch();
}
