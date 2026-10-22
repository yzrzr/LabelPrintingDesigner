package label

import "strings"

// MissingVariables returns meta.requiredVariables paths that data does not
// supply. data is one JSON object or an array of records (the same shapes
// Render accepts). A path is missing when any record lacks it, or when the
// value is null. An empty record list is missing every required path.
//
// A path is dot-separated object keys ("order.receiver.name"). Render does
// not warn about these; a blank field is still printed. The host decides
// whether to reject the job or surface the list.
func MissingVariables(t *Template, data any) []string {
	if t == nil || len(t.Meta.RequiredVariables) == 0 {
		return nil
	}
	records := []any{data}
	if arr, ok := data.([]any); ok {
		records = arr
	}
	seen := map[string]bool{}
	var missing []string
	for _, path := range t.Meta.RequiredVariables {
		if path == "" || seen[path] {
			continue
		}
		seen[path] = true
		if len(records) == 0 || !recordsHave(records, path) {
			missing = append(missing, path)
		}
	}
	return missing
}

func recordsHave(records []any, path string) bool {
	for _, rec := range records {
		if !hasPath(rec, path) {
			return false
		}
	}
	return true
}

func hasPath(v any, path string) bool {
	cur := v
	for _, seg := range strings.Split(path, ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return false
		}
		next, ok := m[seg]
		if !ok || next == nil {
			return false
		}
		cur = next
	}
	return true
}
