//go:build !linux && !darwin

package agent

func runPiCleanupFixture() bool { return false }
