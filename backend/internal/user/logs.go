package user

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/sysutil"
	"npm/internal/types"
)

var LogsDir = "/data/logs"

// SystemLog is the name of the file the backend logs to.
const SystemLog = "backend.log"

const (
	defaultLines = 200
	maxLogLines  = 1000
	chunkSize    = 64 * 1024
	maxScanBytes = 5 * 1024 * 1024
)

// LogSources is exported.
func LogSources(a *access.Access) (map[string]any, error) {
	if err := canAct(a, "logs:list", 0); err != nil {
		return nil, err
	}
	proxy, err := domainHosts(a, &model.ProxyHost{}, true)
	if err != nil {
		return nil, err
	}
	redirection, err := domainHosts(a, &model.RedirectionHost{}, false)
	if err != nil {
		return nil, err
	}
	dead, err := domainHosts(a, &model.DeadHost{}, false)
	if err != nil {
		return nil, err
	}
	streams, err := streamHosts(a)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		logSystem:     map[string]any{fieldLabel: "System"},
		"letsencrypt": map[string]any{fieldLabel: "Let's Encrypt"},
		"hosts": map[string]any{
			kindProxy:       proxy,
			kindRedirection: redirection,
			kindDead:        dead,
			kindStream:      streams,
		},
	}, nil
}

type TailQuery struct {
	Type     string
	HostType string
	HostID   uint
	Channel  string
	Lines    int
	Level    string
	Search   string
}

// TailLog is exported.
func TailLog(a *access.Access, q TailQuery) (map[string]any, error) {
	if err := canAct(a, "logs:list", 0); err != nil {
		return nil, err
	}
	path, err := resolveLog(q)
	if err != nil {
		return nil, err
	}
	lines := q.Lines
	if lines == 0 {
		lines = defaultLines
	}
	if lines < 1 {
		lines = 1
	}
	if lines > maxLogLines {
		lines = maxLogLines
	}
	got, size, truncated, err := readLastLines(path, lines)
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]any{"lines": []string{}, "size": 0, "truncated": false, "exists": false}, nil
		}
		return nil, err
	}
	if q.Type == logSystem && q.Level != "" {
		needle := " " + padEnd(strings.ToUpper(q.Level), 7) + " "
		got = filterContains(got, needle, false)
	}
	if q.Search != "" {
		got = filterContains(got, q.Search, true)
	}
	if got == nil {
		got = []string{}
	}
	return map[string]any{"lines": got, "size": size, "truncated": truncated, "exists": true}, nil
}

func resolveLog(q TailQuery) (string, error) {
	switch q.Type {
	case logSystem:
		return filepath.Join(LogsDir, SystemLog), nil
	case "letsencrypt":
		return filepath.Join(LogsDir, "letsencrypt.log"), nil
	case "host":
		prefix := map[string]string{
			kindProxy: "proxy-host", kindRedirection: "redirection-host", kindDead: "dead-host", kindStream: kindStream,
		}[q.HostType]
		if prefix == "" || q.HostID == 0 || (q.Channel != "access" && q.Channel != "error") {
			return "", errs.Validation("Invalid host log source")
		}
		name := prefix + "-" + strconv.FormatUint(uint64(q.HostID), 10) + "_" + q.Channel + ".log"
		return filepath.Join(LogsDir, name), nil
	default:
		return "", errs.NotFound(q.Type)
	}
}

func seesAll(a *access.Access) bool {
	return a != nil && (a.IsAdmin() || (a.Permissions != nil && a.Permissions.Visibility == valueAll))
}

type domainRow struct {
	ID          uint              `gorm:"column:id"`
	DomainNames types.JSONStrings `gorm:"column:domain_names"`
}

func domainHosts(a *access.Access, row any, proxy bool) ([]map[string]any, error) {
	q := database.DB().Model(row).Select(fieldID, "domain_names").Where("is_deleted = 0")
	if !seesAll(a) && a != nil {
		if proxy && len(a.ProxyHostIDs()) > 0 {
			q = q.Where("owner_user_id = ? OR id IN ?", a.UserID, a.ProxyHostIDs())
		} else {
			q = q.Where("owner_user_id = ?", a.UserID)
		}
	}
	var rows []domainRow
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		label := "Host #" + strconv.FormatUint(uint64(row.ID), 10)
		if len(row.DomainNames) > 0 {
			label = strings.Join(row.DomainNames, ", ")
		}
		out = append(out, map[string]any{fieldID: row.ID, fieldLabel: label})
	}
	return out, nil
}

func streamHosts(a *access.Access) ([]map[string]any, error) {
	q := database.DB().Model(&model.Stream{}).Where("is_deleted = 0")
	if !seesAll(a) && a != nil {
		q = q.Where("owner_user_id = ?", a.UserID)
	}
	var rows []model.Stream
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		label := "Port " + strconv.Itoa(row.IncomingPort) + " → " + row.ForwardingHost + ":" + strconv.Itoa(row.ForwardingPort)
		out = append(out, map[string]any{fieldID: row.ID, fieldLabel: label})
	}
	return out, nil
}

func filterContains(lines []string, needle string, fold bool) []string {
	out := make([]string, 0, len(lines))
	if fold {
		needle = strings.ToLower(needle)
	}
	for _, line := range lines {
		hay := line
		if fold {
			hay = strings.ToLower(line)
		}
		if strings.Contains(hay, needle) {
			out = append(out, line)
		}
	}
	return out
}

func padEnd(s string, n int) string {
	for len(s) < n {
		s += " "
	}
	return s
}

func readLastLines(path string, maxLines int) ([]string, int64, bool, error) {
	f, err := os.Open(path) //nolint:gosec // path is built from an allowlisted log name
	if err != nil {
		return nil, 0, false, err
	}
	defer sysutil.Close(f)
	info, err := f.Stat()
	if err != nil {
		return nil, 0, false, err
	}
	size := info.Size()
	if size == 0 {
		return []string{}, 0, false, nil
	}
	position := size
	var scanned int64
	newlineCount := 0
	chunks := [][]byte{}
	for position > 0 && newlineCount <= maxLines && scanned < maxScanBytes {
		readSize := min(int64(chunkSize), position)
		position -= readSize
		buf := make([]byte, readSize)
		if _, err := f.ReadAt(buf, position); err != nil {
			return nil, 0, false, err
		}
		scanned += readSize
		for _, b := range slices.Backward(buf) {
			if b == '\n' {
				newlineCount++
			}
		}
		chunks = append([][]byte{buf}, chunks...)
	}
	truncated := position > 0 && scanned >= maxScanBytes
	startsOnBoundary := position == 0
	if position > 0 {
		b := make([]byte, 1)
		if _, err := f.ReadAt(b, position-1); err != nil {
			return nil, 0, false, err
		}
		startsOnBoundary = b[0] == '\n'
	}
	text := string(joinBytes(chunks))
	all := strings.Split(text, "\n")
	if !startsOnBoundary && len(all) > 0 {
		all = all[1:]
	}
	if len(all) > 0 && all[len(all)-1] == "" {
		all = all[:len(all)-1]
	}
	if len(all) > maxLines {
		all = all[len(all)-maxLines:]
	}
	return all, size, truncated, nil
}

func joinBytes(chunks [][]byte) []byte {
	n := 0
	for _, c := range chunks {
		n += len(c)
	}
	out := make([]byte, 0, n)
	for _, c := range chunks {
		out = append(out, c...)
	}
	return out
}
