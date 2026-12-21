package user

import (
	"encoding/json"
	"maps"
	"net/http"
	"path"
	"strings"
	"sync"

	"npm/embed"
)

var (
	schemaOnce sync.Once
	schemaDoc  map[string]any
	schemaErr  error
	fileCache  = map[string]map[string]any{}
	fileMu     sync.Mutex
)

// OpenAPI is exported.
func OpenAPI(r *http.Request) (map[string]any, error) {
	base, err := compiledSchema()
	if err != nil || base == nil {
		raw, readErr := embed.Open(embed.Schema, "schema/swagger.json")
		if readErr != nil {
			return nil, readErr
		}
		fallback := map[string]any{}
		if err := json.Unmarshal(raw, &fallback); err != nil {
			return nil, err
		}
		fallback["openapi"] = openAPIVersion
		fallback["servers"] = []any{map[string]any{"url": origin(r) + "/api"}}
		return fallback, nil
	}
	out := map[string]any{}
	maps.Copy(out, base)
	out["openapi"] = openAPIVersion
	out["servers"] = []any{map[string]any{"url": origin(r) + "/api"}}
	if info, ok := base["info"].(map[string]any); ok {
		cloned := map[string]any{}
		maps.Copy(cloned, info)
		major, minor, revision := versionParts()
		cloned["version"] = major + "." + minor + "." + revision
		out["info"] = cloned
	}
	return out, nil
}

func origin(r *http.Request) string {
	if r != nil {
		if o := r.Header.Get("Origin"); o != "" {
			return strings.TrimRight(o, "/")
		}
	}
	scheme := "http"
	if r != nil && r.TLS != nil {
		scheme = "https"
	}
	if r != nil {
		if p := r.Header.Get("X-Forwarded-Proto"); p != "" {
			scheme = p
		}
	}
	host := "127.0.0.1"
	if r != nil && r.Host != "" {
		host = r.Host
	}
	return scheme + "://" + host
}

func versionParts() (string, string, string) {
	return currentVersionParts()
}

func compiledSchema() (map[string]any, error) {
	schemaOnce.Do(func() {
		root, err := loadSchemaFile("schema/swagger.json")
		if err != nil {
			schemaErr = err
			return
		}
		resolved, err := derefNode(root, "schema/swagger.json", map[string]int{})
		if err != nil {
			schemaDoc = root
			schemaDoc["openapi"] = openAPIVersion
			return
		}
		doc, ok := resolved.(map[string]any)
		if !ok {
			schemaDoc = root
			return
		}
		doc["openapi"] = openAPIVersion
		schemaDoc = doc
	})
	return schemaDoc, schemaErr
}

func loadSchemaFile(name string) (map[string]any, error) {
	fileMu.Lock()
	defer fileMu.Unlock()
	if doc, ok := fileCache[name]; ok {
		return doc, nil
	}
	raw, err := embed.Open(embed.Schema, name)
	if err != nil {
		return nil, err
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	fileCache[name] = doc
	return doc, nil
}

func derefNode(node any, base string, stack map[string]int) (any, error) {
	switch n := node.(type) {
	case map[string]any:
		ref, hasRef := n["$ref"].(string)
		out := map[string]any{}
		for k, v := range n {
			if k == "$ref" {
				continue
			}
			dv, err := derefNode(v, base, stack)
			if err != nil {
				return nil, err
			}
			out[k] = dv
		}
		if !hasRef {
			return out, nil
		}
		resolved, err := resolveRef(ref, base, stack)
		if err != nil {
			if len(out) == 0 {
				return map[string]any{"$ref": ref}, nil
			}
			return out, nil
		}
		rm, ok := resolved.(map[string]any)
		if !ok || len(out) == 0 {
			return resolved, nil
		}
		merged := map[string]any{}
		maps.Copy(merged, rm)
		maps.Copy(merged, out)
		return merged, nil
	case []any:
		arr := make([]any, len(n))
		for i, v := range n {
			dv, err := derefNode(v, base, stack)
			if err != nil {
				return nil, err
			}
			arr[i] = dv
		}
		return arr, nil
	default:
		return node, nil
	}
}

func resolveRef(ref, base string, stack map[string]int) (any, error) {
	filePart, pointer, _ := strings.Cut(ref, "#")
	file := base
	if filePart != "" {
		file = path.Clean(path.Join(path.Dir(base), filePart))
	}
	key := file + "#" + pointer
	if stack[key] > 0 {
		return map[string]any{}, nil
	}
	stack[key]++
	defer func() { stack[key]-- }()
	doc, err := loadSchemaFile(file)
	if err != nil {
		return nil, err
	}
	var node any = doc
	if pointer != "" && pointer != "/" {
		node, err = pointerGet(doc, pointer)
		if err != nil {
			return nil, err
		}
	}
	return derefNode(node, file, stack)
}

func pointerGet(doc map[string]any, pointer string) (any, error) {
	var node any = doc
	parts := strings.SplitSeq(pointer, "/")
	for part := range parts {
		if part == "" {
			continue
		}
		part = strings.ReplaceAll(strings.ReplaceAll(part, "~1", "/"), "~0", "~")
		switch cur := node.(type) {
		case map[string]any:
			node = cur[part]
		case []any:
			idx := 0
			for _, c := range part {
				if c < '0' || c > '9' {
					return nil, errPointer
				}
				idx = idx*10 + int(c-'0')
			}
			if idx < 0 || idx >= len(cur) {
				return nil, errPointer
			}
			node = cur[idx]
		default:
			return nil, errPointer
		}
	}
	return node, nil
}

var errPointer = errString("bad json pointer")

type errString string

// Error is exported.
func (e errString) Error() string { return string(e) }

func currentVersionParts() (string, string, string) {
	raw := strings.TrimPrefix(currentVersion(), "v")
	bits := strings.Split(raw, ".")
	major, minor, revision := "2", "0", "0"
	if len(bits) > 0 && bits[0] != "" {
		major = bits[0]
	}
	if len(bits) > 1 {
		minor = bits[1]
	}
	if len(bits) > 2 {
		revision = bits[2]
	}
	return major, minor, revision
}
