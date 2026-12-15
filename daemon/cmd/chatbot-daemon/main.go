package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	"chatbot/daemon/internal/daemon"
	"github.com/spf13/cobra"
)

func main() {
	if err := newRootCmd().Execute(); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
}

func newRootCmd() *cobra.Command {
	root := &cobra.Command{
		Use:           "chatbot-daemon",
		Short:         "Local execution daemon connecting CLI coding agents to ChatBot",
		SilenceUsage:  true,
		SilenceErrors: true,
	}

	root.AddCommand(
		newLoginCmd(),
		newProbeCmd(),
		newStartCmd(),
		newStatusCmd(),
	)
	return root
}

func newLoginCmd() *cobra.Command {
	var serverURL string
	var token string

	cmd := &cobra.Command{
		Use:   "login",
		Short: "Verify credentials against the ChatBot server and save daemon configuration",
		RunE: func(cmd *cobra.Command, _ []string) error {
			serverURL = strings.TrimRight(strings.TrimSpace(serverURL), "/")
			token = strings.TrimSpace(token)
			if serverURL == "" {
				return fmt.Errorf("--server is required")
			}
			if token == "" {
				return fmt.Errorf("--token is required")
			}

			ctx, cancel := context.WithTimeout(cmd.Context(), 15*time.Second)
			defer cancel()

			client := daemon.NewClient(serverURL, token)
			me, err := client.GetAuthMe(ctx)
			if err != nil {
				return fmt.Errorf("verify token with %s/api/v1/auth/me: %w", serverURL, err)
			}

			saved, err := daemon.LoadSavedConfig()
			if err != nil {
				return err
			}
			saved.ServerURL = serverURL
			saved.Token = token
			if saved.DaemonID == "" {
				saved.DaemonID = daemon.GenerateDaemonID()
			}
			if err := daemon.SaveConfig(saved); err != nil {
				return err
			}

			cfgPath, _ := daemon.ConfigPath()
			fmt.Fprintf(cmd.OutOrStdout(), "Logged in as %s (%s)\n", me.Account.Username, me.Account.Email)
			fmt.Fprintf(cmd.OutOrStdout(), "Daemon ID: %s\n", saved.DaemonID)
			fmt.Fprintf(cmd.OutOrStdout(), "Config saved to %s\n", cfgPath)
			return nil
		},
	}

	cmd.Flags().StringVar(&serverURL, "server", "", "ChatBot gateway base URL (e.g. http://127.0.0.1:7900)")
	cmd.Flags().StringVar(&token, "token", "", "Personal Access Token (pat_...) or Bearer JWT")
	return cmd
}

func newProbeCmd() *cobra.Command {
	var agentsFilter []string

	cmd := &cobra.Command{
		Use:   "probe",
		Short: "Detect locally installed coding agent CLIs and scan local 3-root skills",
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := context.WithTimeout(cmd.Context(), 20*time.Second)
			defer cancel()

			probed := daemon.ProbeAgents(ctx, agentsFilter)
			out := cmd.OutOrStdout()
			if len(probed) == 0 {
				fmt.Fprintln(out, "No supported local agent CLIs detected on PATH.")
				return nil
			}

			w := tabwriter.NewWriter(out, 0, 0, 2, ' ', 0)
			fmt.Fprintln(w, "PLATFORM\tVERSION\tSKILLS\tPATH")
			totalSkills := 0
			for _, a := range probed {
				skills, err := daemon.ScanLocalSkills(a.Platform)
				if err != nil {
					skills = nil
				}
				providerCount, universalCount, pluginCount := 0, 0, 0
				for _, s := range skills {
					switch s.Root {
					case "provider":
						providerCount++
					case "universal":
						universalCount++
					case "plugin":
						pluginCount++
					}
				}
				totalSkills += len(skills)
				ver := a.Version
				if ver == "" {
					ver = "(unknown)"
				}
				skillSummary := fmt.Sprintf("%d (p:%d u:%d pl:%d)", len(skills), providerCount, universalCount, pluginCount)
				fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", a.Platform, ver, skillSummary, a.Path)
			}
			_ = w.Flush()
			fmt.Fprintf(out, "\nDetected %d CLI(s), %d skill entries scanned across provider/universal/plugin roots.\n", len(probed), totalSkills)
			return nil
		},
	}

	cmd.Flags().StringSliceVar(&agentsFilter, "agents", nil, "Optional comma-separated list of platforms to probe")
	return cmd
}

func newStartCmd() *cobra.Command {
	var serverURL string
	var token string
	var workdir string
	var agentsFilter []string
	var maxConcurrency int
	var debug bool

	cmd := &cobra.Command{
		Use:   "start",
		Short: "Start the ChatBot local execution daemon",
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, err := daemon.ResolveConfig(daemon.ConfigOverrides{
				ServerURL:      serverURL,
				Token:          token,
				Workdir:        workdir,
				Agents:         agentsFilter,
				MaxConcurrency: maxConcurrency,
			})
			if err != nil {
				return err
			}

			level := slog.LevelInfo
			if debug {
				level = slog.LevelDebug
			}
			var logWriter io.Writer = os.Stderr
			var logPath string
			if p, logPathErr := daemon.DefaultDaemonLogPath(); logPathErr == nil {
				if rot, openErr := daemon.OpenDaemonLogWriter(p, daemon.DefaultDaemonLogMaxBytes, daemon.DefaultDaemonLogMaxBackups); openErr == nil {
					defer rot.Close()
					logWriter = io.MultiWriter(os.Stderr, rot)
					logPath = p
				}
			}
			logger := slog.New(slog.NewTextHandler(logWriter, &slog.HandlerOptions{Level: level}))

			d, err := daemon.New(cfg, logger)
			if err != nil {
				return err
			}

			ctx, stop := signal.NotifyContext(cmd.Context(), syscall.SIGINT, syscall.SIGTERM)
			defer stop()

			logger.Info("starting chatbot-daemon",
				"daemon_id", cfg.DaemonID,
				"server", cfg.ServerURL,
				"workdir", cfg.Workdir,
				"concurrency", cfg.MaxConcurrency,
				"log_file", logPath,
			)
			if err := d.Run(ctx); err != nil && ctx.Err() == nil {
				return err
			}
			logger.Info("chatbot-daemon stopped cleanly")
			return nil
		},
	}

	cmd.Flags().StringVar(&serverURL, "server", "", "Override ChatBot gateway base URL")
	cmd.Flags().StringVar(&token, "token", "", "Override Bearer token")
	cmd.Flags().StringSliceVar(&agentsFilter, "agents", nil, "Comma-separated list of agent platforms to register (e.g. claude,codex,opencode,antigravity)")
	cmd.Flags().StringVar(&workdir, "workdir", "", "Working directory for executed agent tasks")
	cmd.Flags().IntVar(&maxConcurrency, "concurrency", daemon.DefaultMaxConcurrency, "Maximum concurrent tasks")
	cmd.Flags().BoolVar(&debug, "debug", false, "Enable debug logging")
	return cmd
}

func newStatusCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show saved ChatBot daemon configuration status",
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfgPath, err := daemon.ConfigPath()
			if err != nil {
				return err
			}
			saved, err := daemon.LoadSavedConfig()
			if err != nil {
				return err
			}
			out := cmd.OutOrStdout()
			fmt.Fprintf(out, "Config path: %s\n", cfgPath)
			if saved.ServerURL == "" {
				fmt.Fprintln(out, "Server URL:  (not configured)")
			} else {
				fmt.Fprintf(out, "Server URL:  %s\n", saved.ServerURL)
			}
			if saved.DaemonID == "" {
				fmt.Fprintln(out, "Daemon ID:   (not initialized)")
			} else {
				fmt.Fprintf(out, "Daemon ID:   %s\n", saved.DaemonID)
			}
			if saved.Token != "" {
				fmt.Fprintln(out, "Token:       configured")
			} else {
				fmt.Fprintln(out, "Token:       not configured")
			}
			if saved.Workdir != "" {
				fmt.Fprintf(out, "Workdir:     %s\n", saved.Workdir)
			}
			if logPath, err := daemon.DefaultDaemonLogPath(); err == nil && logPath != "" {
				fmt.Fprintf(out, "Log file:    %s\n", logPath)
			}
			return nil
		},
	}
}
