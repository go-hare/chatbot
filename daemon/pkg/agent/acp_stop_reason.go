package agent

import "strings"

// failACPRunOnStopReason fails a run that would otherwise report "completed"
// when the ACP session/prompt response says the turn did not finish its work.
func failACPRunOnStopReason(agentName, finalStatus, finalError, stopReason string) (string, string) {
	if finalStatus != "completed" {
		return finalStatus, finalError
	}
	if msg := acpStopReasonFailure(agentName, stopReason); msg != "" {
		return "failed", msg
	}
	return finalStatus, finalError
}

// acpStopReasonFailure returns the run error for a stopReason that means the
// turn ended without finishing, or "" when it did finish (end_turn, or a
// response that omits the field) or was cancelled.
// None of the messages may contain both "token" and "limit" so taskfailure
// does not misclassify an output-length cap as a context window overflow.
func acpStopReasonFailure(agentName, stopReason string) string {
	switch reason := strings.TrimSpace(stopReason); reason {
	case "", "end_turn", "cancelled":
		return ""
	case "max_tokens":
		return agentName + " stopped: the model hit its output length limit"
	case "max_turn_requests":
		return agentName + " stopped: the turn reached its maximum number of model requests"
	case "refusal":
		return agentName + " stopped: the provider refused the request"
	default:
		return acpTruncateError(agentName + " ended the turn with stopReason=" + reason)
	}
}
