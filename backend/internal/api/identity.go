package api

import (
	"net/http"
	"strconv"
	"strings"

	"npm/internal/access"
	"npm/internal/api/httpx"
	"npm/internal/config"
	"npm/internal/errs"
	"npm/internal/ratelimit"
	"npm/internal/setup"
	"npm/internal/types"
	"npm/internal/user"

	"github.com/go-chi/chi/v5"
)

// RegisterIdentity is exported.
func RegisterIdentity(r chi.Router) {
	r.Group(func(r chi.Router) {
		for _, p := range []string{
			"/tokens", "/tokens/2fa", "/users", "/users/{user_id}", "/users/{user_id}/auth",
			"/users/{user_id}/permissions", "/users/{user_id}/login", "/users/{user_id}/2fa",
			"/users/{user_id}/2fa/enable", "/users/{user_id}/2fa/backup-codes",
			"/settings", "/settings/{setting_id}", "/audit-log", "/audit-log/{event_id}",
			"/reports/hosts", "/logs/sources", "/logs/tail", "/version/check", "/schema",
			"/ci/certbot-plugins", "/ci/certbot-plugins/{plugin}",
		} {
			r.Options(p, func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNoContent)
			})
		}
		r.With(ratelimit.Login).Post("/tokens", postToken)
		r.Get("/tokens", authed(getToken))
		r.With(ratelimit.TwoFactor).Post("/tokens/2fa", postToken2FA)

		r.Get("/users", authed(getUsers))
		r.Post("/users", postUser)
		r.Delete("/users", deleteUsers)
		r.Get("/users/{user_id}", authed(getUser))
		r.Put("/users/{user_id}", authed(putUser))
		r.Delete("/users/{user_id}", authed(deleteUser))
		r.Put("/users/{user_id}/auth", authed(putAuth))
		r.Put("/users/{user_id}/permissions", authed(putPermissions))
		r.Post("/users/{user_id}/login", authed(postLoginAs))
		r.Get("/users/{user_id}/2fa", authed(get2FA))
		r.Post("/users/{user_id}/2fa", authed(post2FA))
		r.Delete("/users/{user_id}/2fa", authed(delete2FA))
		r.Post("/users/{user_id}/2fa/enable", authed(post2FAEnable))
		r.Post("/users/{user_id}/2fa/backup-codes", authed(postBackupCodes))

		r.Get("/settings", authed(getSettings))
		r.Get("/settings/{setting_id}", authed(getSetting))
		r.Put("/settings/{setting_id}", authed(putSetting))

		r.Get("/audit-log", authed(getAudit))
		r.Get("/audit-log/{event_id}", authed(getAuditOne))
		r.Get("/reports/hosts", authed(getHostReport))
		r.Get("/logs/sources", authed(getLogSources))
		r.Get("/logs/tail", authed(getLogTail))
		r.Get("/version/check", getVersion)
		r.Get("/schema", getSchema)
		r.Get("/ci/certbot-plugins", getCIPlugins)
		r.Post("/ci/certbot-plugins/{plugin}", postCIPlugin)
	})
}

func authed(h func(http.ResponseWriter, *http.Request, *access.Access)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		a, err := loadAccess(r)
		if err != nil {
			httpx.Error(w, r, err)
			return
		}
		if err := requireSession(a); err != nil {
			httpx.Error(w, r, err)
			return
		}
		h(w, r, a)
	}
}

func loadAccess(r *http.Request) (*access.Access, error) {
	return access.Load(bearer(r))
}

func requireSession(a *access.Access) error {
	if a == nil {
		return errs.Permission(nil)
	}
	for _, scope := range a.Scope {
		if scope == "user" || scope == "admin" {
			return nil
		}
	}
	return errs.Permission(nil)
}

func userID(r *http.Request, a *access.Access, allowMe bool) (uint, error) {
	raw := chi.URLParam(r, "user_id")
	if allowMe && raw == "me" {
		if a == nil || a.UserID == 0 {
			return 0, errs.Validation("Invalid user id")
		}
		return a.UserID, nil
	}
	n, err := strconv.ParseUint(raw, 10, 64)
	if err != nil || n == 0 {
		return 0, errs.Validation("Invalid user id")
	}
	return uint(n), nil
}

func expandOf(r *http.Request) []string {
	raw := r.URL.Query().Get("expand")
	if raw == "" {
		return nil
	}
	return strings.Split(raw, ",")
}

func postToken(w http.ResponseWriter, r *http.Request) {
	var body user.TokenRequest
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	if body.Expiry == "" {
		body.Expiry = r.URL.Query().Get("expiry")
	}
	result, err := user.Login(body)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func getToken(w http.ResponseWriter, r *http.Request, a *access.Access) {
	result, err := user.Refresh(a, r.URL.Query().Get("expiry"), r.URL.Query().Get("scope"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func postToken2FA(w http.ResponseWriter, r *http.Request) {
	var body user.TwoFARequest
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	if body.Expiry == "" {
		body.Expiry = r.URL.Query().Get("expiry")
	}
	result, err := user.Verify2FA(body)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func getUsers(w http.ResponseWriter, r *http.Request, a *access.Access) {
	rows, err := user.List(a, expandOf(r), r.URL.Query().Get("query"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, rows)
}

func postUser(w http.ResponseWriter, r *http.Request) {
	ready, err := setup.IsSetup()
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var a *access.Access
	if ready {
		a, err = loadAccess(r)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if err := requireSession(a); err != nil {
			writeErr(w, r, err)
			return
		}
	}
	var body user.CreateUser
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	created, err := user.Create(a, body)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.Created(w, created)
}

func deleteUsers(w http.ResponseWriter, r *http.Request) {
	if !config.CI() {
		writeErr(w, r, errs.NotFound(""))
		return
	}
	if err := user.DeleteAll(); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func getUser(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := user.Get(a, id, expandOf(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func putUser(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var body user.UpdateUser
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := user.Update(a, id, body)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func deleteUser(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := user.Delete(a, id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func putAuth(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var body user.AuthInput
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	if err := user.SetPassword(a, id, body); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func putPermissions(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var body user.PermissionBody
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	if err := user.SetPermissions(a, id, body); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func postLoginAs(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, false)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	result, err := user.LoginAs(a, id)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func get2FA(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	status, err := user.Status2FA(a, id)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, status)
}

func post2FA(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	result, err := user.Start2FA(a, id)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func delete2FA(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	code := r.URL.Query().Get("code")
	if code == "" {
		writeErr(w, r, errs.Validation("Missing required parameter: code"))
		return
	}
	if err := user.Disable2FA(a, id, code); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func post2FAEnable(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var body struct {
		Code string `json:"code"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	result, err := user.Enable2FA(a, id, body.Code)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func postBackupCodes(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := userID(r, a, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var body struct {
		Code string `json:"code"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	result, err := user.RegenerateBackupCodes(a, id, body.Code)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func getSettings(w http.ResponseWriter, r *http.Request, a *access.Access) {
	rows, err := user.ListSettings(a)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, rows)
}

func getSetting(w http.ResponseWriter, r *http.Request, a *access.Access) {
	row, err := user.GetSetting(a, chi.URLParam(r, "setting_id"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func putSetting(w http.ResponseWriter, r *http.Request, a *access.Access) {
	var body struct {
		Value *string        `json:"value"`
		Meta  *types.JSONMap `json:"meta"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := user.UpdateSetting(a, chi.URLParam(r, "setting_id"), body.Value, body.Meta)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func getAudit(w http.ResponseWriter, r *http.Request, a *access.Access) {
	rows, err := user.ListAudit(a, expandOf(r), r.URL.Query().Get("query"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, rows)
}

func getAuditOne(w http.ResponseWriter, r *http.Request, a *access.Access) {
	id, err := strconv.ParseUint(chi.URLParam(r, "event_id"), 10, 64)
	if err != nil || id == 0 {
		writeErr(w, r, errs.Validation("Invalid event id"))
		return
	}
	row, err := user.GetAudit(a, uint(id), expandOf(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func getHostReport(w http.ResponseWriter, r *http.Request, a *access.Access) {
	row, err := user.HostReport(a)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func getLogSources(w http.ResponseWriter, r *http.Request, a *access.Access) {
	row, err := user.LogSources(a)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func getLogTail(w http.ResponseWriter, r *http.Request, a *access.Access) {
	q, err := parseTail(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := user.TailLog(a, q)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func parseTail(r *http.Request) (user.TailQuery, error) {
	q := r.URL.Query()
	out := user.TailQuery{Type: q.Get("type"), HostType: q.Get("host_type"), Channel: q.Get("channel"), Level: q.Get("level"), Search: q.Get("search")}
	switch out.Type {
	case "system", "letsencrypt", "host":
	case "":
		return out, errs.Validation("type is required")
	default:
		return out, errs.Validation("Invalid log type")
	}
	if out.HostType != "" {
		switch out.HostType {
		case "proxy", "redirection", "dead", "stream":
		default:
			return out, errs.Validation("Invalid host log source")
		}
	}
	if out.Channel != "" && out.Channel != "access" && out.Channel != "error" {
		return out, errs.Validation("Invalid host log source")
	}
	if raw := q.Get("host_id"); raw != "" {
		n, err := strconv.ParseUint(raw, 10, 64)
		if err != nil || n < 1 {
			return out, errs.Validation("Invalid host id")
		}
		out.HostID = uint(n)
	}
	if raw := q.Get("lines"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 1000 {
			return out, errs.Validation("Invalid lines")
		}
		out.Lines = n
	}
	if out.Level != "" {
		switch strings.ToUpper(out.Level) {
		case "INFO", "WARN", "ERROR", "DEBUG", "SUCCESS", "FATAL", "COMPLETE":
			out.Level = strings.ToUpper(out.Level)
		default:
			return out, errs.Validation("Invalid level")
		}
	}
	if out.Search != "" && len(out.Search) > 200 {
		return out, errs.Validation("Invalid search")
	}
	return out, nil
}

func getVersion(w http.ResponseWriter, _ *http.Request) {
	httpx.OK(w, user.CheckVersion())
}

func getSchema(w http.ResponseWriter, r *http.Request) {
	doc, err := user.OpenAPI(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, doc)
}

func getCIPlugins(w http.ResponseWriter, r *http.Request) {
	if !config.CI() {
		writeErr(w, r, errs.NotFound(r.URL.Path))
		return
	}
	_, raw, err := user.CertbotPlugins()
	if err != nil {
		writeErr(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func postCIPlugin(w http.ResponseWriter, r *http.Request) {
	if !config.CI() {
		writeErr(w, r, errs.NotFound(r.URL.Path))
		return
	}
	ok, err := user.CertbotPluginExists(chi.URLParam(r, "plugin"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if !ok {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"Plugin not found"}`))
		return
	}
	httpx.OK(w, true)
}
