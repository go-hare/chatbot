package daemon

import (
	"strings"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/taskfailure"
)

const (
	FailureReasonIterationLimit          = string(taskfailure.ReasonIterationLimit)
	FailureReasonAgentFallbackMsg        = "agent_fallback_message"
	FailureReasonAPIInvalidRequest       = string(taskfailure.ReasonAPIInvalidRequest)
	FailureReasonCodexSemanticInactivity = "codex_semantic_inactivity"
	FailureReasonCodexResumeOversized    = "codex_resume_oversized"
	FailureReasonOpenCodeClockSkew       = "opencode_clock_skew"
)

const poisonedOutputMaxLen = 320

var poisonedMarkers = []struct {
	Substring string
	Reason    string
}{
	{"i reached the iteration limit", FailureReasonIterationLimit},
	{"put your final update inside the content string", FailureReasonAgentFallbackMsg},
}

func classifyOpenCodeClockSkew(provider, errMsg string) (string, bool) {
	if strings.EqualFold(strings.TrimSpace(provider), "opencode") && strings.HasPrefix(errMsg, agent.ErrOpenCodeClockSkew.Error()) {
		return FailureReasonOpenCodeClockSkew, true
	}
	return "", false
}

func classifyPoisonedOutput(output string) (string, bool) {
	if taskfailure.ContextExhaustedCompletion(output) {
		return string(taskfailure.ReasonAgentContextOverflow), true
	}
	trimmed := strings.TrimSpace(output)
	if trimmed == "" || len(trimmed) > poisonedOutputMaxLen {
		return "", false
	}
	lowered := strings.ToLower(trimmed)
	for _, m := range poisonedMarkers {
		if strings.Contains(lowered, m.Substring) {
			return m.Reason, true
		}
	}
	return "", false
}

func classifyPoisonedError(errMsg string) (string, bool) {
	errMsg = taskfailure.WithoutCodebuddyProtocolSummary(errMsg)
	if taskfailure.InvalidRequestReason(errMsg) == taskfailure.ReasonAPIInvalidRequest {
		return FailureReasonAPIInvalidRequest, true
	}
	return "", false
}

func classifyResumeUnsafeTransport(provider, errMsg string) (string, bool) {
	if !strings.EqualFold(strings.TrimSpace(provider), "codex") {
		return "", false
	}
	if agent.CodexResumeOverflowError(errMsg) {
		return FailureReasonCodexResumeOversized, true
	}
	return "", false
}

// classifyResumeUnsafeTimeout reports whether a timeout means the recorded
// session should not be resumed. Intentionally provider-specific: ordinary
// daemon/backend timeouts are infrastructure-shaped and keep the resume
// pointer so retries can continue the in-flight conversation.
func classifyResumeUnsafeTimeout(provider, errMsg string) (string, bool) {
	if strings.ToLower(strings.TrimSpace(provider)) != "codex" || errMsg == "" {
		return "", false
	}
	lowered := strings.ToLower(errMsg)
	if strings.Contains(lowered, strings.ToLower(agent.CodexSemanticInactivityMarker)) ||
		strings.Contains(lowered, strings.ToLower(agent.CodexFirstTurnNoProgressMarker)) {
		return FailureReasonCodexSemanticInactivity, true
	}
	return "", false
}

func classifySessionPoisoning(provider string, res agent.Result) (string, bool) {
	if res.Status == "completed" {
		return classifyPoisonedOutput(res.Output)
	}
	if reason, ok := classifyPoisonedError(res.Error); ok {
		return reason, true
	}
	if reason, ok := classifyResumeUnsafeTransport(provider, res.Error); ok {
		return reason, true
	}
	if reason, ok := classifyResumeUnsafeTimeout(provider, res.Error); ok {
		return reason, true
	}
	if reason, ok := classifyOpenCodeClockSkew(provider, res.Error); ok {
		return reason, true
	}
	if taskfailure.UnresumableHistory(res.Error) {
		return FailureReasonAPIInvalidRequest, true
	}
	if taskfailure.AuthMethodUnresolved(res.Error) {
		return string(taskfailure.ReasonAgentProviderAuthOrAccess), true
	}
	return "", false
}

func shouldRetryWithFreshSession(result agent.Result, priorSessionID string, tools int32, provider string) bool {
	if result.Status != "failed" || priorSessionID == "" || tools > 0 {
		return false
	}
	if result.ResumeRejected || result.ResumeRejectedTransient {
		return true
	}
	if taskfailure.UnresumableHistory(result.Error) {
		return true
	}
	if taskfailure.AuthMethodUnresolved(result.Error) {
		return true
	}
	if !agent.ResumeRejectionUndetectable(provider) {
		return false
	}
	return result.SessionID == "" && freshSessionMayHelp(result.Error)
}

func freshSessionMayHelp(errText string) bool {
	switch taskfailure.Classify(errText) {
	case taskfailure.ReasonAgentProviderNetwork,
		taskfailure.ReasonAgentProviderContentFilter,
		taskfailure.ReasonAgentProviderCapacityOrRateLimit,
		taskfailure.ReasonAgentProviderQuotaLimit,
		taskfailure.ReasonAgentProviderServerError,
		taskfailure.ReasonAgentProviderAuthOrAccess,
		taskfailure.ReasonAgentMissingConfig,
		taskfailure.ReasonAgentModelNotFoundOrUnavailable,
		taskfailure.ReasonAgentRuntimeMissingExecutable,
		taskfailure.ReasonAgentRuntimeVersionUnsupported,
		taskfailure.ReasonAgentTimeout:
		return false
	default:
		return true
	}
}

func mergeAgentUsage(a, b map[string]agent.TokenUsage) map[string]agent.TokenUsage {
	if len(a) == 0 && len(b) == 0 {
		return nil
	}
	out := make(map[string]agent.TokenUsage, len(a)+len(b))
	for model, u := range a {
		out[model] = u
	}
	for model, u := range b {
		cur := out[model]
		cur.InputTokens += u.InputTokens
		cur.OutputTokens += u.OutputTokens
		cur.CacheReadTokens += u.CacheReadTokens
		cur.CacheWriteTokens += u.CacheWriteTokens
		cur.CostUSDTicks += u.CostUSDTicks
		out[model] = cur
	}
	return out
}

func reconcileFreshRetryResult(first agent.Result, firstUsage map[string]agent.TokenUsage, firstTools int32, retry agent.Result, retryTools int32, retryErr error) (agent.Result, int32) {
	switch {
	case retryErr != nil:
		first.Usage = firstUsage
		return first, firstTools
	case retry.SessionID != "":
		retry.Usage = mergeAgentUsage(firstUsage, retry.Usage)
		return retry, retryTools
	case retry.Status == "completed":
		retry.Usage = mergeAgentUsage(firstUsage, retry.Usage)
		return retry, retryTools
	default:
		first.Usage = mergeAgentUsage(firstUsage, retry.Usage)
		return first, firstTools
	}
}
