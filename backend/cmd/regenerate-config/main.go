// Command regenerate-config rewrites the nginx config of every enabled host and stream.
package main

import (
	"bufio"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"strings"

	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/hostsvc"
)

const description = "This will iterate over all Hosts and regenerate their Nginx configs."

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout); err != nil {
		log.Fatal(err)
	}
}

func run(args []string, stdin io.Reader, stdout io.Writer) error {
	fs := flag.NewFlagSet("regenerate-config", flag.ContinueOnError)
	fs.SetOutput(stdout)
	var yes, dryRun bool
	fs.BoolVar(&yes, "y", false, "don't ask for confirmation")
	fs.BoolVar(&yes, "yes", false, "don't ask for confirmation")
	fs.BoolVar(&dryRun, "dry-run", false, "list the hosts that would be regenerated without changing anything")
	fs.Usage = func() {
		_, _ = fmt.Fprintf(stdout, "\n%s\n\nUsage: regenerate-config [-h|--help] [-y|--yes] [--dry-run]\n\n", description)
	}
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}

	if !yes && !dryRun && !confirm(stdin, stdout) {
		_, _ = fmt.Fprintln(stdout, "Aborting.")
		return nil
	}

	prefix := ""
	if dryRun {
		prefix = "[DRY RUN] "
	}
	logf := func(format string, args ...any) { log.Printf(prefix+format, args...) }

	if err := config.Load(); err != nil {
		return err
	}
	if !config.Current.Database.Configured() {
		return errors.New("no database is configured")
	}
	if _, err := database.Connect(); err != nil {
		return err
	}
	defer database.Close()

	failed, err := hostsvc.RegenerateAll(dryRun, logf)
	if err != nil {
		return err
	}
	if failed > 0 {
		return fmt.Errorf("%d config(s) failed to regenerate", failed)
	}
	logf("Completed")
	return nil
}

func confirm(stdin io.Reader, stdout io.Writer) bool {
	_, _ = fmt.Fprintf(stdout, "%s\n\nAre you sure you want to proceed? (y/N) ", description)
	answer, _ := bufio.NewReader(stdin).ReadString('\n')
	return strings.EqualFold(strings.TrimSpace(answer), "y")
}
