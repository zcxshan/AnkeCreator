//go:build windows

// ============================================================
// NGA 图床上传工具（单文件 EXE）
//
// 内嵌 index.html 页面并在本机 127.0.0.1:38471 提供 HTTP 服务，
// 同时代页面访问 NGA（浏览器无法自定义 Cookie 请求头且 NGA 无 CORS）。
//
// 上传 / 回帖协议与安科作者助手项目保持一致：
//   1) GET /post.php?action=reply&tid=..&fid=.. 取 __U.auth
//   2) POST img8.nga.cn / img.nga.cn  attach.php?__lib=upload&__act=attach&lite=js
//   3) POST /post.php  action=reply，附件用制表符分隔并带结尾制表符
//
// 仅监听本机、仅访问 NGA 官方域名、不持久化 Cookie。
// ============================================================

package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
	"unsafe"
)

//go:embed index.html
var indexHTML []byte

const (
	port       = 38471
	baseURL    = "https://bbs.nga.cn"
	defaultFID = "784"
	userAgent  = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

var imageHosts = []string{"https://img8.nga.cn", "https://img.nga.cn"}

// ============================================================
// 正则
// ============================================================

var (
	reAuth          = regexp.MustCompile(`"auth"\s*:\s*"([^"]+)"`)
	reImagePath     = regexp.MustCompile(`(?i)(?:\./)?(mon_\d+/\d+/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|gif|webp))`)
	reJsSrc         = regexp.MustCompile(`document\.getElementById\('vtfevgtrfeg\d+'\)\.src\s*=\s*([^;]+)`)
	reAid           = regexp.MustCompile(`(aid~[^\s'"$]+)`)
	reHex32Exact    = regexp.MustCompile(`(?i)^[0-9a-f]{32}$`)
	reHex32Find     = regexp.MustCompile(`(?i)([0-9a-f]{32})`)
	reMonStart      = regexp.MustCompile(`(?i)^\.?/?mon_\d+/\d+/`)
	reFidJSON       = regexp.MustCompile(`(?i)"fid"\s*:\s*(\d+)`)
	reFidInput      = regexp.MustCompile(`(?i)name="fid"\s+value="([0-9]+)"`)
	reFidQuery      = regexp.MustCompile(`[?&]fid=([0-9]+)`)
	reAuthSimple    = regexp.MustCompile(`(?i)"auth"\s*:\s*"([0-9a-zA-Z]+)"`)
	rePid           = regexp.MustCompile(`(?i)pid[=#]?([0-9]+)`)
	reCharset       = regexp.MustCompile(`(?i)charset=([a-zA-Z0-9_-]+)`)
	reAttachments   = regexp.MustCompile(`attachments\s*:\s*'([^']*)'`)
	reAttCheck      = regexp.MustCompile(`attachments_check\s*:\s*'([^']*)'`)
	reAttURL        = regexp.MustCompile(`url\s*:\s*'([^']*)'`)
	reNeedLogin     = regexp.MustCompile(`需要登录|请先登录|您需要登录|未登录`)
	reNeedLoginSoft = regexp.MustCompile(`需要登录|请先登录|您需要登录`)
	reRateLimit     = regexp.MustCompile(`发帖间隔|时间间隔|间隔过短|发帖过快|操作过于频繁|秒内不能发帖|请稍后再试`)
	reLocked        = regexp.MustCompile(`主题已被锁定|主题已锁定|锁帖|主题已关闭|禁止回复|无权回复|不能回复`)
	reNoPerm        = regexp.MustCompile(`用户组|权限不足|无权发帖|无法发帖`)
	reSuccess       = regexp.MustCompile(`操作成功|回复成功|发表成功`)
	reLoginURL      = regexp.MustCompile(`(?i)login|passport|nukaga`)
	reStyleBlock    = regexp.MustCompile(`(?is)<style[^>]*>.*?</style>`)
	reScriptBlock   = regexp.MustCompile(`(?is)<script[^>]*>.*?</script>`)
	reTag           = regexp.MustCompile(`<[^>]+>`)
	reSpaces        = regexp.MustCompile(`\s+`)
)

// ============================================================
// Windows API：GBK 解码 + 错误弹窗
// ============================================================

var (
	kernel32                = syscall.NewLazyDLL("kernel32.dll")
	procMultiByteToWideChar = kernel32.NewProc("MultiByteToWideChar")
	user32                  = syscall.NewLazyDLL("user32.dll")
	procMessageBoxW         = user32.NewProc("MessageBoxW")
)

func gbkToUTF8(b []byte) (string, bool) {
	if len(b) == 0 {
		return "", true
	}
	n, _, _ := procMultiByteToWideChar.Call(936, 0, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)), 0, 0)
	if n == 0 {
		return "", false
	}
	buf := make([]uint16, n)
	n2, _, _ := procMultiByteToWideChar.Call(936, 0, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)), uintptr(unsafe.Pointer(&buf[0])), n)
	if n2 == 0 {
		return "", false
	}
	return syscall.UTF16ToString(buf[:n2]), true
}

func messageBox(title, text string) {
	t, _ := syscall.UTF16PtrFromString(text)
	ti, _ := syscall.UTF16PtrFromString(title)
	procMessageBoxW.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(ti)), 0x10)
}

// ============================================================
// 响应文本解码（NGA 经典页面多为 GBK）
// ============================================================

func decodeResponse(b []byte, contentType string) string {
	cs := ""
	if m := reCharset.FindStringSubmatch(contentType); len(m) > 1 {
		cs = strings.ToLower(m[1])
	}
	if strings.Contains(cs, "utf") {
		return string(b)
	}
	if utf8.Valid(b) {
		return string(b)
	}
	if s, ok := gbkToUTF8(b); ok {
		return s
	}
	return string(b)
}

func respText(resp *http.Response) string {
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 20*1024*1024))
	return decodeResponse(body, resp.Header.Get("Content-Type"))
}

func snippet(html string) string {
	s := reStyleBlock.ReplaceAllString(html, " ")
	s = reScriptBlock.ReplaceAllString(s, " ")
	s = reTag.ReplaceAllString(s, " ")
	s = strings.ReplaceAll(s, "&nbsp;", " ")
	s = strings.ReplaceAll(s, "&NBSP;", " ")
	s = strings.TrimSpace(reSpaces.ReplaceAllString(s, " "))
	runes := []rune(s)
	if len(runes) > 200 {
		runes = runes[:200]
	}
	return string(runes)
}

// ============================================================
// NGA 解析函数
// ============================================================

func extractAuth(text string) string {
	if m := reAuth.FindStringSubmatch(text); len(m) > 1 {
		return m[1]
	}
	return ""
}

func cleanImagePath(s string) string {
	s = strings.TrimSpace(s)
	for {
		if strings.HasPrefix(s, "./") {
			s = s[2:]
		} else if strings.HasPrefix(s, "/") {
			s = s[1:]
		} else {
			break
		}
	}
	return s
}

type AttachmentInfo struct {
	Attachment string
	CheckCode  string
	ImagePath  string
}

func parseNgaAttachmentResponse(text string) (AttachmentInfo, bool) {
	var info AttachmentInfo
	if m := reJsSrc.FindStringSubmatch(text); len(m) > 1 {
		expr := m[1]
		if q := strings.Index(expr, "?"); q >= 0 {
			param := strings.SplitN(expr[q+1:], "'", 2)[0]
			for _, part := range strings.Split(param, "$") {
				v := strings.TrimSpace(part)
				if info.Attachment == "" && strings.HasPrefix(v, "aid~") {
					info.Attachment = v
				} else if info.CheckCode == "" && reHex32Exact.MatchString(v) {
					info.CheckCode = v
				} else if info.ImagePath == "" && reMonStart.MatchString(v) {
					info.ImagePath = cleanImagePath(v)
				}
			}
		}
	}
	if info.Attachment == "" {
		if m := reAid.FindStringSubmatch(text); len(m) > 1 {
			info.Attachment = m[1]
		}
	}
	if info.CheckCode == "" {
		if m := reHex32Find.FindStringSubmatch(text); len(m) > 1 {
			info.CheckCode = m[1]
		}
	}
	if info.ImagePath == "" {
		if m := reImagePath.FindStringSubmatch(text); len(m) > 1 {
			info.ImagePath = cleanImagePath(m[1])
		}
	}
	if info.Attachment == "" || info.CheckCode == "" || info.ImagePath == "" {
		return AttachmentInfo{}, false
	}
	return info, true
}

func parseNgaJsonAttachmentResponse(text string) (AttachmentInfo, bool) {
	pick := func(re *regexp.Regexp) string {
		if m := re.FindStringSubmatch(text); len(m) > 1 {
			return m[1]
		}
		return ""
	}
	info := AttachmentInfo{
		Attachment: pick(reAttachments),
		CheckCode:  pick(reAttCheck),
		ImagePath:  cleanImagePath(pick(reAttURL)),
	}
	if info.Attachment == "" || info.CheckCode == "" || info.ImagePath == "" {
		return AttachmentInfo{}, false
	}
	return info, true
}

func buildNgaImageURL(imagePath string) string {
	return "https://img.nga.cn/attachments/" + cleanImagePath(imagePath)
}

func findFid(text string) string {
	for _, re := range []*regexp.Regexp{reFidJSON, reFidInput, reFidQuery} {
		if m := re.FindStringSubmatch(text); len(m) > 1 {
			return m[1]
		}
	}
	return ""
}

func extractThreadIdentity(text string) (fid, auth string) {
	fid = findFid(text)
	if m := reAuthSimple.FindStringSubmatch(text); len(m) > 1 {
		auth = m[1]
	}
	return
}

func buildReplyBody(tid, fid, content string, atts []Attachment) string {
	v := url.Values{}
	v.Set("action", "reply")
	if fid != "" {
		v.Set("fid", fid)
	}
	v.Set("tid", tid)
	v.Set("post_content", content)
	v.Set("step", "2")
	v.Set("lite", "htmljs")
	v.Set("nojump", "1")
	v.Set("post_opt", "0")
	v.Set("__inchst", "UTF-8")

	var ids, checks []string
	for _, a := range atts {
		if strings.TrimSpace(a.Attachment) != "" && strings.TrimSpace(a.CheckCode) != "" {
			ids = append(ids, a.Attachment)
			checks = append(checks, a.CheckCode)
		}
	}
	if len(ids) > 0 {
		v.Set("attachments", strings.Join(ids, "\t")+"\t")
		v.Set("attachments_check", strings.Join(checks, "\t")+"\t")
	}
	return v.Encode()
}

// ============================================================
// 回帖响应解析
// ============================================================

type ReplyResult struct {
	OK    bool   `json:"ok"`
	PID   string `json:"pid,omitempty"`
	Error string `json:"error,omitempty"`
}

func parseAPIPayload(html string) map[string]any {
	marker := strings.Index(html, "script_muti_get_var_store")
	if marker < 0 {
		trimmed := strings.TrimSpace(html)
		if strings.HasPrefix(trimmed, "{") {
			var m map[string]any
			if json.Unmarshal([]byte(trimmed), &m) == nil {
				return m
			}
		}
		return nil
	}
	rel := strings.Index(html[marker:], "{")
	if rel < 0 {
		return nil
	}
	start := marker + rel
	depth := 0
	inString := false
	escaped := false
	for i := start; i < len(html); i++ {
		ch := html[i]
		if inString {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inString = false
			}
			continue
		}
		if ch == '"' {
			inString = true
		} else if ch == '{' {
			depth++
		} else if ch == '}' {
			depth--
			if depth == 0 {
				var m map[string]any
				if json.Unmarshal([]byte(html[start:i+1]), &m) == nil {
					return m
				}
				return nil
			}
		}
	}
	return nil
}

func readMessages(payload map[string]any) (map[string]any, bool) {
	if payload == nil {
		return nil, false
	}
	var bag any
	if data, ok := payload["data"].(map[string]any); ok {
		bag = data["__MESSAGE"]
	}
	if bag == nil {
		bag = payload["__MESSAGE"]
	}
	switch v := bag.(type) {
	case []any:
		m := make(map[string]any, len(v))
		for i, item := range v {
			m[strconv.Itoa(i)] = item
		}
		return m, true
	case map[string]any:
		return v, true
	}
	return nil, false
}

func truthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case string:
		return x != ""
	case bool:
		return x
	case float64:
		return x != 0
	default:
		return true
	}
}

func asString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case bool:
		if x {
			return "true"
		}
		return "false"
	default:
		return fmt.Sprintf("%v", x)
	}
}

func extractPid(s string) string {
	if m := rePid.FindStringSubmatch(s); len(m) > 1 {
		return m[1]
	}
	return ""
}

func interpretReplyResponse(status int, html, location string) ReplyResult {
	if status == 401 || status == 403 {
		return ReplyResult{Error: "NGA 登录态已失效，请重新登录后再发送"}
	}
	payload := parseAPIPayload(html)
	if msgs, ok := readMessages(payload); ok {
		if !truthy(msgs["0"]) {
			pid := ""
			if jump, ok := msgs["6"].(string); ok && jump != "" {
				pid = extractPid(jump)
			}
			if pid == "" {
				if p := extractPid(location); p != "" {
					pid = p
				} else {
					pid = extractPid(html)
				}
			}
			return ReplyResult{OK: true, PID: pid}
		}
		msg := asString(msgs["1"])
		if msg == "" {
			msg = asString(msgs["0"])
		}
		if msg == "" {
			msg = "发帖失败"
		}
		return ReplyResult{Error: msg}
	}
	if payload != nil {
		if e, ok := payload["error"].(string); ok && strings.TrimSpace(e) != "" {
			return ReplyResult{Error: e}
		}
	}
	if status >= 300 && status < 400 {
		loc := location
		if reLoginURL.MatchString(loc) {
			return ReplyResult{Error: "NGA 登录态已失效，请重新登录后再发送"}
		}
		pid := extractPid(loc)
		if pid == "" {
			pid = extractPid(html)
		}
		if strings.Contains(loc, "read.php") || strings.Contains(loc, "pid=") || pid != "" {
			return ReplyResult{OK: true, PID: pid}
		}
	}
	if reNeedLogin.MatchString(html) {
		return ReplyResult{Error: "NGA 登录态已失效，请重新登录后再发送"}
	}
	if reRateLimit.MatchString(html) {
		return ReplyResult{Error: "发帖过于频繁，请稍后再试"}
	}
	if reLocked.MatchString(html) {
		return ReplyResult{Error: "该主题已被锁定或禁止回复"}
	}
	if reNoPerm.MatchString(html) {
		return ReplyResult{Error: "当前账号无发帖权限"}
	}
	if reSuccess.MatchString(html) {
		return ReplyResult{OK: true, PID: extractPid(location)}
	}
	if status >= 500 {
		return ReplyResult{Error: fmt.Sprintf("NGA 服务异常（HTTP %d）", status)}
	}
	sn := snippet(html)
	detail := []string{fmt.Sprintf("HTTP %d", status)}
	if location != "" {
		detail = append(detail, "跳转 "+location)
	}
	if sn != "" {
		detail = append(detail, "响应「"+sn+"」")
	}
	return ReplyResult{Error: "回复失败：未能识别 NGA 返回内容（" + strings.Join(detail, "，") + "）"}
}

// ============================================================
// HTTP 请求
// ============================================================

func newTransport() *http.Transport {
	return &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		ForceAttemptHTTP2:     false,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second,
		IdleConnTimeout:       60 * time.Second,
	}
}

var (
	client = &http.Client{
		Timeout:   120 * time.Second,
		Transport: newTransport(),
	}
	noRedirectClient = &http.Client{
		Timeout:   120 * time.Second,
		Transport: newTransport(),
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
)

func buildHeaders(cookie string) map[string]string {
	h := map[string]string{
		"User-Agent":      userAgent,
		"Accept":          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
		"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
		"Referer":         baseURL + "/",
	}
	if strings.TrimSpace(cookie) != "" {
		h["Cookie"] = strings.TrimSpace(cookie)
	}
	return h
}

func doReq(c *http.Client, method, target string, headers map[string]string, body io.Reader, contentType string) (*http.Response, error) {
	req, err := http.NewRequest(method, target, body)
	if err != nil {
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	return c.Do(req)
}

func escapeQuotes(s string) string {
	return strings.NewReplacer("\\", "\\\\", `"`, `\"`).Replace(s)
}

// ============================================================
// 上传 / 回帖逻辑
// ============================================================

type UploadRequest struct {
	Cookie       string `json:"cookie"`
	Fid          string `json:"fid"`
	Tid          string `json:"tid"`
	FileName     string `json:"fileName"`
	MimeType     string `json:"mimeType"`
	BufferBase64 string `json:"bufferBase64"`
	Watermark    bool   `json:"watermark"`
}

type UploadResult struct {
	OK         bool   `json:"ok"`
	URL        string `json:"url,omitempty"`
	Attachment string `json:"attachment,omitempty"`
	CheckCode  string `json:"checkCode,omitempty"`
	ImagePath  string `json:"imagePath,omitempty"`
	Error      string `json:"error,omitempty"`
}

type Attachment struct {
	Attachment string `json:"attachment"`
	CheckCode  string `json:"checkCode"`
}

type ReplyRequest struct {
	Cookie      string       `json:"cookie"`
	Tid         string       `json:"tid"`
	Fid         string       `json:"fid"`
	Content     string       `json:"content"`
	Attachments []Attachment `json:"attachments"`
}

func uploadToNga(pr UploadRequest) UploadResult {
	cookie := strings.TrimSpace(pr.Cookie)
	if cookie == "" {
		return UploadResult{Error: "未登录 NGA，请先填写 Cookie"}
	}
	if strings.TrimSpace(pr.BufferBase64) == "" {
		return UploadResult{Error: "缺少图片数据"}
	}

	fid := strings.TrimSpace(pr.Fid)
	if fid == "" {
		fid = defaultFID
	}
	tid := strings.TrimSpace(pr.Tid)
	fileName := strings.TrimSpace(pr.FileName)
	if fileName == "" {
		fileName = "image_" + strconv.FormatInt(time.Now().UnixMilli(), 10) + ".png"
	}
	mimeType := strings.TrimSpace(pr.MimeType)
	if mimeType == "" {
		mimeType = "image/png"
	}

	// 1) 取 auth 凭证：优先回复页，拿不到再退回发帖页
	auth := ""
	if tid != "" {
		target := fmt.Sprintf("%s/post.php?action=reply&tid=%s&fid=%s", baseURL, url.QueryEscape(tid), url.QueryEscape(fid))
		if resp, err := doReq(client, http.MethodGet, target, buildHeaders(cookie), nil, ""); err == nil {
			text := respText(resp)
			resp.Body.Close()
			if reNeedLoginSoft.MatchString(text) {
				return UploadResult{Error: "NGA 登录态已失效，请重新登录后再试"}
			}
			idFid, idAuth := extractThreadIdentity(text)
			if idFid != "" {
				fid = idFid
			}
			if a := extractAuth(text); a != "" {
				auth = a
			} else {
				auth = idAuth
			}
		}
	}
	if auth == "" {
		target := fmt.Sprintf("%s/post.php?action=new&fid=%s", baseURL, url.QueryEscape(fid))
		resp, err := doReq(client, http.MethodGet, target, buildHeaders(cookie), nil, "")
		if err != nil {
			return UploadResult{Error: "NGA 图片上传失败：" + err.Error()}
		}
		text := respText(resp)
		resp.Body.Close()
		if reNeedLoginSoft.MatchString(text) {
			return UploadResult{Error: "NGA 登录态已失效，请重新登录后再试"}
		}
		auth = extractAuth(text)
	}
	if auth == "" {
		return UploadResult{Error: "无法获取 NGA 上传凭证（auth），请确认已登录且对应版块可访问"}
	}

	// 2) 上传附件（主图床不可用时自动换备用域名重试一次）
	bytesData, err := base64.StdEncoding.DecodeString(pr.BufferBase64)
	if err != nil {
		return UploadResult{Error: "图片数据解码失败"}
	}
	referer := fmt.Sprintf("%s/post.php?action=new&fid=%s", baseURL, url.QueryEscape(fid))
	if tid != "" {
		referer = fmt.Sprintf("%s/post.php?action=reply&tid=%s&fid=%s", baseURL, url.QueryEscape(tid), url.QueryEscape(fid))
	}

	lastErr := ""
	for _, host := range imageHosts {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fields := [][2]string{
			{"v2", "1"},
			{"func", "upload"},
			{"fid", fid},
			{"auth", auth},
			{"attachment_file1_dscp", ""},
			{"attachment_file1_url_utf8_name", url.QueryEscape(fileName)},
			{"origin_domain", "bbs.nga.cn"},
			{"attachment_file1_auto_size", ""},
			{"attachment_file1_watermark", ""},
			{"attachment_file1_img", "1"},
			{"attachment_file1_thumb", "1"},
			{"noprefix", ""},
		}
		if pr.Watermark {
			fields[8][1] = "br"
		}
		for _, f := range fields {
			_ = mw.WriteField(f[0], f[1])
		}
		partHeader := make(textproto.MIMEHeader)
		partHeader.Set("Content-Disposition", fmt.Sprintf(`form-data; name="attachment_file1"; filename="%s"`, escapeQuotes(fileName)))
		partHeader.Set("Content-Type", mimeType)
		part, werr := mw.CreatePart(partHeader)
		if werr != nil {
			lastErr = "构造上传表单失败：" + werr.Error()
			continue
		}
		_, _ = part.Write(bytesData)
		_ = mw.Close()

		hdrs := map[string]string{
			"User-Agent": userAgent,
			"Accept":     "*/*",
			"Referer":    referer,
			"Origin":     baseURL,
			"Cookie":     cookie,
		}
		target := host + "/attach.php?__lib=upload&__act=attach&lite=js"
		resp, err := doReq(client, http.MethodPost, target, hdrs, &buf, mw.FormDataContentType())
		if err != nil {
			lastErr = "NGA 图片上传失败：" + err.Error()
			continue
		}
		text := respText(resp)
		resp.Body.Close()
		info, ok := parseNgaJsonAttachmentResponse(text)
		if !ok {
			info, ok = parseNgaAttachmentResponse(text)
		}
		if resp.StatusCode == http.StatusOK && ok {
			return UploadResult{
				OK:         true,
				URL:        buildNgaImageURL(info.ImagePath),
				Attachment: info.Attachment,
				CheckCode:  info.CheckCode,
				ImagePath:  info.ImagePath,
			}
		}
		if resp.StatusCode == http.StatusOK {
			lastErr = "未能解析 NGA 附件响应（缺少附件标识或校验码）"
		} else {
			lastErr = fmt.Sprintf("NGA 返回 HTTP %d", resp.StatusCode)
		}
	}
	if lastErr == "" {
		lastErr = "NGA 图片上传失败"
	}
	return UploadResult{Error: lastErr}
}

func replyToThread(pr ReplyRequest) ReplyResult {
	cookie := strings.TrimSpace(pr.Cookie)
	if cookie == "" {
		return ReplyResult{Error: "未登录 NGA，请先填写 Cookie"}
	}
	tid := strings.TrimSpace(pr.Tid)
	if tid == "" {
		return ReplyResult{Error: "缺少主题帖 tid"}
	}
	if strings.TrimSpace(pr.Content) == "" {
		return ReplyResult{Error: "回复正文为空，未发送"}
	}

	fid := strings.TrimSpace(pr.Fid)
	if fid == "" {
		target := fmt.Sprintf("%s/read.php?tid=%s", baseURL, url.QueryEscape(tid))
		resp, err := doReq(client, http.MethodGet, target, buildHeaders(cookie), nil, "")
		if err != nil {
			return ReplyResult{Error: "发送失败：" + err.Error()}
		}
		text := respText(resp)
		status := resp.StatusCode
		resp.Body.Close()
		if status == http.StatusForbidden || reNeedLogin.MatchString(text) {
			return ReplyResult{Error: "NGA 登录态已失效，请重新登录后再发送"}
		}
		fid = findFid(text)
	}
	if fid == "" {
		return ReplyResult{Error: "无法识别 NGA 版块 ID（fid），请检查帖子链接是否正确"}
	}

	referer := fmt.Sprintf("%s/post.php?action=reply&tid=%s&fid=%s", baseURL, url.QueryEscape(tid), url.QueryEscape(fid))
	body := buildReplyBody(tid, fid, pr.Content, pr.Attachments)
	hdrs := buildHeaders(cookie)
	hdrs["Origin"] = baseURL
	hdrs["Referer"] = referer

	resp, err := doReq(noRedirectClient, http.MethodPost, baseURL+"/post.php", hdrs, strings.NewReader(body), "application/x-www-form-urlencoded")
	if err != nil {
		return ReplyResult{Error: "发送失败：" + err.Error()}
	}
	text := respText(resp)
	location := resp.Header.Get("Location")
	status := resp.StatusCode
	resp.Body.Close()
	return interpretReplyResponse(status, text, location)
}

// ============================================================
// 内嵌 NGA 登录窗口（Edge / Chrome --app 窗口 + CDP 读取 Cookie）
// 行为参考安科作者助手：打开独立登录窗口，用户登录后自动关闭并回传 Cookie。
// ============================================================

type LoginResult struct {
	OK        bool   `json:"ok"`
	Cookie    string `json:"cookie,omitempty"`
	UID       string `json:"uid,omitempty"`
	Cancelled bool   `json:"cancelled,omitempty"`
	Error     string `json:"error,omitempty"`
}

type cdpTarget struct {
	Type                 string `json:"type"`
	URL                  string `json:"url"`
	Title                string `json:"title"`
	WebSocketDebuggerURL string `json:"webSocketDebuggerUrl"`
}

var (
	loginMu         sync.Mutex
	activeLoginPort int
	activeLoginDir  string
)

func hiddenCommand(name string, args ...string) *exec.Cmd {
	cmd := exec.Command(name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	return cmd
}

// 关闭占用指定配置目录的 Edge/Chrome 进程（含子进程）：
// 新版本 Edge 的启动进程会很快退出并把窗口交给另一个进程，不能再用启动 PID 去判断/结束窗口。
func killBrowserByDir(dir string) {
	if dir == "" {
		return
	}
	safe := strings.ReplaceAll(dir, "'", "''")
	script := fmt.Sprintf(
		"$d='%s'; Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'msedge.exe' -or $_.Name -eq 'chrome.exe') -and $_.CommandLine -and $_.CommandLine.Contains($d) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
		safe,
	)
	_ = hiddenCommand("powershell", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script).Run()
}

// 通过 CDP 的 Browser.close 让浏览器整棵进程树正常退出。
func closeBrowserViaCDP(port int) bool {
	if port <= 0 {
		return false
	}
	client := &http.Client{Timeout: 1200 * time.Millisecond}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/json/version", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var info struct {
		WebSocketDebuggerURL string `json:"webSocketDebuggerUrl"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&info) != nil || info.WebSocketDebuggerURL == "" {
		return false
	}
	ws, err := dialWS(info.WebSocketDebuggerURL)
	if err != nil {
		return false
	}
	defer ws.close()
	data, _ := json.Marshal(map[string]any{"id": 1, "method": "Browser.close"})
	_ = ws.conn.SetDeadline(time.Now().Add(1500 * time.Millisecond))
	return ws.writeFrame(0x1, data) == nil
}

// 关闭某个登录窗口配置目录对应的浏览器（优先 CDP 正常退出，兜底按命令行清理）。
func closeProfileBrowsers(dir string) {
	if dir == "" {
		return
	}
	if data, err := os.ReadFile(filepath.Join(dir, "DevToolsActivePort")); err == nil {
		lines := strings.Split(strings.TrimSpace(string(data)), "\n")
		if len(lines) > 0 {
			if p, err := strconv.Atoi(strings.TrimSpace(lines[0])); err == nil && p > 0 {
				if closeBrowserViaCDP(p) {
					time.Sleep(250 * time.Millisecond)
				}
			}
		}
	}
	killBrowserByDir(dir)
}

func killActiveLoginBrowser() {
	loginMu.Lock()
	port, dir := activeLoginPort, activeLoginDir
	activeLoginPort, activeLoginDir = 0, ""
	loginMu.Unlock()
	if port > 0 {
		closeBrowserViaCDP(port)
	}
	if dir != "" {
		killBrowserByDir(dir)
	}
}

// ---------- 极简 WebSocket 客户端（仅用于 Chrome DevTools Protocol） ----------

type wsConn struct {
	conn   net.Conn
	br     *bufio.Reader
	mu     sync.Mutex
	nextID int
}

func dialWS(wsURL string) (*wsConn, error) {
	u, err := url.Parse(wsURL)
	if err != nil {
		return nil, err
	}
	host := u.Host
	if !strings.Contains(host, ":") {
		host += ":80"
	}
	conn, err := net.DialTimeout("tcp", host, 4*time.Second)
	if err != nil {
		return nil, err
	}
	keyBytes := make([]byte, 16)
	_, _ = rand.Read(keyBytes)
	key := base64.StdEncoding.EncodeToString(keyBytes)
	req := fmt.Sprintf("GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n",
		u.RequestURI(), u.Host, key)
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := conn.Write([]byte(req)); err != nil {
		_ = conn.Close()
		return nil, err
	}
	br := bufio.NewReader(conn)
	statusLine, err := br.ReadString('\n')
	if err != nil || !strings.Contains(statusLine, "101") {
		_ = conn.Close()
		return nil, fmt.Errorf("websocket 握手失败：%s", strings.TrimSpace(statusLine))
	}
	for {
		line, err := br.ReadString('\n')
		if err != nil {
			_ = conn.Close()
			return nil, err
		}
		if line == "\r\n" || line == "\n" {
			break
		}
	}
	_ = conn.SetDeadline(time.Time{})
	return &wsConn{conn: conn, br: br}, nil
}

func (w *wsConn) close() {
	if w != nil && w.conn != nil {
		_ = w.conn.Close()
	}
}

func (w *wsConn) writeFrame(opcode byte, payload []byte) error {
	var buf bytes.Buffer
	buf.WriteByte(0x80 | opcode)
	n := len(payload)
	mask := make([]byte, 4)
	_, _ = rand.Read(mask)
	switch {
	case n < 126:
		buf.WriteByte(0x80 | byte(n))
	case n <= 65535:
		buf.WriteByte(0x80 | 126)
		var ext [2]byte
		binary.BigEndian.PutUint16(ext[:], uint16(n))
		buf.Write(ext[:])
	default:
		buf.WriteByte(0x80 | 127)
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(n))
		buf.Write(ext[:])
	}
	buf.Write(mask)
	masked := make([]byte, n)
	for i := 0; i < n; i++ {
		masked[i] = payload[i] ^ mask[i%4]
	}
	buf.Write(masked)
	_, err := w.conn.Write(buf.Bytes())
	return err
}

func (w *wsConn) readFrame() (fin bool, opcode byte, payload []byte, err error) {
	var hdr [2]byte
	if _, err = io.ReadFull(w.br, hdr[:]); err != nil {
		return
	}
	fin = hdr[0]&0x80 != 0
	opcode = hdr[0] & 0x0f
	masked := hdr[1]&0x80 != 0
	length := uint64(hdr[1] & 0x7f)
	switch length {
	case 126:
		var ext [2]byte
		if _, err = io.ReadFull(w.br, ext[:]); err != nil {
			return
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err = io.ReadFull(w.br, ext[:]); err != nil {
			return
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	var mask [4]byte
	if masked {
		if _, err = io.ReadFull(w.br, mask[:]); err != nil {
			return
		}
	}
	if length > 64*1024*1024 {
		err = fmt.Errorf("websocket 消息过大")
		return
	}
	payload = make([]byte, length)
	if _, err = io.ReadFull(w.br, payload); err != nil {
		return
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return
}

func (w *wsConn) readMessage() (byte, []byte, error) {
	var full []byte
	var firstOp byte
	for {
		fin, op, payload, err := w.readFrame()
		if err != nil {
			return 0, nil, err
		}
		if op == 0x9 {
			_ = w.writeFrame(0xA, payload)
			continue
		}
		if op == 0xA {
			continue
		}
		if op == 0x8 {
			return 0x8, payload, nil
		}
		if firstOp == 0 {
			firstOp = op
		}
		full = append(full, payload...)
		if fin {
			return firstOp, full, nil
		}
	}
}

func (w *wsConn) call(method string, params any) (map[string]any, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.nextID++
	id := w.nextID
	req := map[string]any{"id": id, "method": method}
	if params != nil {
		req["params"] = params
	}
	data, _ := json.Marshal(req)
	_ = w.conn.SetDeadline(time.Now().Add(4 * time.Second))
	if err := w.writeFrame(0x1, data); err != nil {
		return nil, err
	}
	for {
		op, payload, err := w.readMessage()
		if err != nil {
			return nil, err
		}
		if op == 0x8 {
			return nil, fmt.Errorf("websocket 已关闭")
		}
		var msg map[string]any
		if json.Unmarshal(payload, &msg) != nil {
			continue
		}
		if idv, ok := msg["id"].(float64); ok && int(idv) == id {
			if errObj, has := msg["error"]; has && errObj != nil {
				return nil, fmt.Errorf("CDP 错误：%v", errObj)
			}
			res, _ := msg["result"].(map[string]any)
			if res == nil {
				res = map[string]any{}
			}
			return res, nil
		}
	}
}

func toCookieMaps(v any) []map[string]any {
	arr, _ := v.([]any)
	out := make([]map[string]any, 0, len(arr))
	for _, it := range arr {
		if m, ok := it.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func (w *wsConn) getCookiesForURL() ([]map[string]any, error) {
	res, err := w.call("Network.getCookies", map[string]any{"urls": []string{"https://bbs.nga.cn/"}})
	if err != nil {
		return nil, err
	}
	return toCookieMaps(res["cookies"]), nil
}

func (w *wsConn) getAllNgaCookies() ([]map[string]any, error) {
	res, err := w.call("Network.getAllCookies", nil)
	if err != nil {
		return nil, err
	}
	all := toCookieMaps(res["cookies"])
	out := make([]map[string]any, 0, len(all))
	for _, c := range all {
		domain, _ := c["domain"].(string)
		if strings.Contains(domain, "nga.cn") || strings.Contains(domain, "ngabbs.com") {
			out = append(out, c)
		}
	}
	return out, nil
}

// 从 CDP 返回的 Cookie 列表中提取 NGA 登录态。
// 处理同名 Cookie 重复的情况（如游客 ngaPassportUid=guest... 与真实 UID 并存），
// 优先采用非游客值，避免取错。
func extractLoginCookie(cookies []map[string]any) (cookie, uid, cid string, ok bool) {
	var order []string
	vals := make(map[string]string, len(cookies))
	for _, c := range cookies {
		name, _ := c["name"].(string)
		value, _ := c["value"].(string)
		if name == "" {
			continue
		}
		if _, seen := vals[name]; !seen {
			order = append(order, name)
		}
		if name == "ngaPassportUid" {
			prev := vals[name]
			if strings.HasPrefix(value, "guest") && prev != "" && !strings.HasPrefix(prev, "guest") {
				uid = prev
				continue
			}
			vals[name] = value
			uid = value
			continue
		}
		if name == "ngaPassportCid" {
			if value != "" {
				vals[name] = value
				cid = value
			}
			continue
		}
		vals[name] = value
	}
	if uid == "" || cid == "" {
		return "", "", "", false
	}
	var parts []string
	for _, name := range order {
		if vals[name] != "" {
			parts = append(parts, name+"="+vals[name])
		}
	}
	return strings.Join(parts, "; "), uid, cid, true
}

// ---------- 登录窗口 ----------

func findBrowserExe() string {
	candidates := []string{
		`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
		`C:\Program Files\Microsoft\Edge\Application\msedge.exe`,
		`C:\Program Files\Google\Chrome\Application\chrome.exe`,
		`C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`,
	}
	for _, base := range []string{os.Getenv("PROGRAMFILES(X86)"), os.Getenv("PROGRAMFILES"), os.Getenv("LOCALAPPDATA")} {
		if base == "" {
			continue
		}
		candidates = append(candidates,
			filepath.Join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
			filepath.Join(base, "Google", "Chrome", "Application", "chrome.exe"),
		)
	}
	for _, p := range candidates {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}

func loginProfileRoot() string {
	if la := os.Getenv("LOCALAPPDATA"); la != "" {
		return filepath.Join(la, "NGAImageUploader", "sessions")
	}
	return filepath.Join(os.TempDir(), "NGAImageUploader", "sessions")
}

func loginLegacyProfileDir() string {
	if la := os.Getenv("LOCALAPPDATA"); la != "" {
		return filepath.Join(la, "NGAImageUploader", "browser-profile")
	}
	return filepath.Join(os.TempDir(), "NGAImageUploader", "browser-profile")
}

// 每次登录使用全新的临时浏览器配置，避免与残留 Edge 进程冲突（进程接管后
// 启动进程会立即退出，导致登录窗口与轮询脱节），也避免旧登录态串号。
func newLoginProfileDir() (string, error) {
	root := loginProfileRoot()
	if err := os.MkdirAll(root, 0o755); err != nil {
		return "", err
	}
	// 清理上次遗留的临时会话目录与旧版固定配置目录：先关掉仍在占用它们的浏览器
	if entries, err := os.ReadDir(root); err == nil {
		for _, e := range entries {
			p := filepath.Join(root, e.Name())
			closeProfileBrowsers(p)
			_ = removeDirRetry(p, 2)
		}
	}
	legacy := loginLegacyProfileDir()
	closeProfileBrowsers(legacy)
	_ = removeDirRetry(legacy, 2)
	buf := make([]byte, 4)
	_, _ = rand.Read(buf)
	dir := filepath.Join(root, fmt.Sprintf("login-%d-%x", time.Now().UnixMilli(), buf))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

func removeDirRetry(dir string, attempts int) error {
	var lastErr error
	for i := 0; i < attempts; i++ {
		lastErr = os.RemoveAll(dir)
		if lastErr == nil {
			return nil
		}
		time.Sleep(300 * time.Millisecond)
	}
	return lastErr
}

// 用一次全新的 CDP 连接读取当前目标页面的 NGA Cookie。
// 不复用长连接：登录过程会经历页面跳转、iframe 表单提交等，长连接容易卡在旧目标上。
func readCookieFromCDP(port int) (LoginResult, bool) {
	targets := fetchCDPTargets(port)
	var pages []cdpTarget
	for _, t := range targets {
		if t.Type == "page" && t.WebSocketDebuggerURL != "" {
			pages = append(pages, t)
		}
	}
	if len(pages) == 0 {
		return LoginResult{}, false
	}
	// 优先查询 NGA 页面目标
	for i := 0; i < len(pages); i++ {
		for j := i + 1; j < len(pages); j++ {
			ui := strings.Contains(pages[i].URL, "bbs.nga.cn")
			uj := strings.Contains(pages[j].URL, "bbs.nga.cn")
			if !ui && uj {
				pages[i], pages[j] = pages[j], pages[i]
			}
		}
	}
	for _, t := range pages {
		ws, err := dialWS(t.WebSocketDebuggerURL)
		if err != nil {
			continue
		}
		_, _ = ws.call("Network.enable", nil)
		cookies, err := ws.getCookiesForURL()
		if err != nil {
			ws.close()
			continue
		}
		cookie, uid, _, ok := extractLoginCookie(cookies)
		if !ok {
			if all, err2 := ws.getAllNgaCookies(); err2 == nil {
				cookie, uid, _, ok = extractLoginCookie(all)
			}
		}
		ws.close()
		if ok {
			return LoginResult{OK: true, Cookie: cookie, UID: uid}, true
		}
		// Cookie 在浏览器上下文中是共享的，读取成功但未登录即可结束本轮
		return LoginResult{}, true
	}
	return LoginResult{}, true
}

func pickFreePort() int {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0
	}
	defer ln.Close()
	if addr, ok := ln.Addr().(*net.TCPAddr); ok {
		return addr.Port
	}
	return 0
}

func fetchCDPTargets(port int) []cdpTarget {
	client := &http.Client{Timeout: 800 * time.Millisecond}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/json/list", port))
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	var list []cdpTarget
	if json.NewDecoder(io.LimitReader(resp.Body, 4*1024*1024)).Decode(&list) != nil {
		return nil
	}
	return list
}

// 打开独立浏览器窗口进入 NGA 登录页，轮询 Cookie 直到出现 ngaPassportUid/Cid。
// 行为与安科作者助手的内嵌 NGA 登录窗口一致：登录成功自动关闭窗口并返回 Cookie 字符串。
func loginWithBrowserWindow() LoginResult {
	exe := findBrowserExe()
	if exe == "" {
		return LoginResult{Error: "未找到 Edge / Chrome 浏览器，无法打开登录窗口，请手动粘贴 Cookie"}
	}
	dir, err := newLoginProfileDir()
	if err != nil {
		return LoginResult{Error: "创建登录窗口数据目录失败：" + err.Error()}
	}
	port := pickFreePort()
	if port == 0 {
		_ = os.RemoveAll(dir)
		return LoginResult{Error: "无法分配本地调试端口，请重试"}
	}

	args := []string{
		"--user-data-dir=" + dir,
		fmt.Sprintf("--remote-debugging-port=%d", port),
		"--remote-allow-origins=*",
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-features=msEdgeSidebarV2",
		"--app=" + baseURL + "/",
		"--window-size=940,760",
	}
	cmd := hiddenCommand(exe, args...)
	if err := cmd.Start(); err != nil {
		_ = os.RemoveAll(dir)
		return LoginResult{Error: "打开登录窗口失败：" + err.Error()}
	}
	// 仅用于回收启动进程句柄。注意：Edge 的启动进程可能在窗口打开后立刻退出
	// （窗口由另一个 Edge 进程接管），因此绝不能把它当成“用户关闭了窗口”。
	go func() { _ = cmd.Wait() }()

	loginMu.Lock()
	activeLoginPort = port
	activeLoginDir = dir
	loginMu.Unlock()

	// 关闭窗口/清理数据目录放到后台，避免拖慢 Cookie 返回
	cleanup := func() {
		loginMu.Lock()
		if activeLoginDir == dir {
			activeLoginPort = 0
			activeLoginDir = ""
		}
		loginMu.Unlock()
		go func() {
			_ = removeDirRetry(dir, 12)
			if _, err := os.Stat(dir); err == nil {
				killBrowserByDir(dir)
				_ = removeDirRetry(dir, 6)
			}
		}()
	}
	defer cleanup()

	deadline := time.Now().Add(5 * time.Minute)
	sawTarget := false
	emptyPolls := 0

	for time.Now().Before(deadline) {
		res, hasTarget := readCookieFromCDP(port)
		if res.OK {
			// 登录成功：先通过 CDP 关闭登录窗口，再返回 Cookie
			closeBrowserViaCDP(port)
			return res
		}
		if hasTarget {
			sawTarget = true
			emptyPolls = 0
		} else {
			emptyPolls++
			if sawTarget && emptyPolls >= 6 {
				// 调试端口持续约 3 秒不可用：窗口已被用户关闭
				return LoginResult{Cancelled: true}
			}
			if !sawTarget && emptyPolls >= 40 {
				return LoginResult{Error: "登录窗口启动失败，请重试或手动粘贴 Cookie"}
			}
		}
		time.Sleep(500 * time.Millisecond)
	}
	return LoginResult{Error: "登录超时，请重试"}
}

// 清除登录窗口的浏览器数据（退出登录 / 切换账号）
func logoutBrowserData() error {
	killActiveLoginBrowser()
	root := loginProfileRoot()
	if entries, err := os.ReadDir(root); err == nil {
		for _, e := range entries {
			p := filepath.Join(root, e.Name())
			closeProfileBrowsers(p)
			_ = removeDirRetry(p, 6)
		}
	}
	legacy := loginLegacyProfileDir()
	closeProfileBrowsers(legacy)
	var lastErr error
	for _, dir := range []string{root, loginLegacyProfileDir()} {
		if err := removeDirRetry(dir, 6); err != nil {
			lastErr = err
		}
	}
	return lastErr
}

// ============================================================
// 本地 HTTP 服务
// ============================================================

func setCors(w http.ResponseWriter) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	setCors(w)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func readJSONBody(r *http.Request, dst any) error {
	data, err := io.ReadAll(io.LimitReader(r.Body, 90*1024*1024))
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return nil
	}
	return json.Unmarshal(data, dst)
}

func openBrowser(target string) {
	_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", target).Start()
}

func healthOK() bool {
	c := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/api/health", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var data map[string]any
	if json.NewDecoder(resp.Body).Decode(&data) != nil {
		return false
	}
	ok, _ := data["ok"].(bool)
	return ok
}

func newMux() *http.ServeMux {
	mux := http.NewServeMux()

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			setCors(w)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != http.MethodGet || (r.URL.Path != "/" && r.URL.Path != "/index.html") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(indexHTML)
	})

	mux.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			setCors(w)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"app":      "nga-image-uploader",
			"shutdown": true,
		})
	})

	mux.HandleFunc("/api/shutdown", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			setCors(w)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "仅支持 POST"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		go func() {
			killActiveLoginBrowser()
			time.Sleep(350 * time.Millisecond)
			os.Exit(0)
		}()
	})

	mux.HandleFunc("/api/nga/login", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			setCors(w)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, LoginResult{Error: "仅支持 POST"})
			return
		}
		writeJSON(w, http.StatusOK, loginWithBrowserWindow())
	})

	mux.HandleFunc("/api/nga/logout", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			setCors(w)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "仅支持 POST"})
			return
		}
		if err := logoutBrowserData(); err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": "清除登录数据失败（可能登录窗口尚未关闭）：" + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.HandleFunc("/api/nga/upload", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			setCors(w)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, UploadResult{Error: "仅支持 POST"})
			return
		}
		var req UploadRequest
		if err := readJSONBody(r, &req); err != nil {
			writeJSON(w, http.StatusBadRequest, UploadResult{Error: "请求数据格式错误：" + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, uploadToNga(req))
	})

	mux.HandleFunc("/api/nga/reply", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			setCors(w)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, ReplyResult{Error: "仅支持 POST"})
			return
		}
		var req ReplyRequest
		if err := readJSONBody(r, &req); err != nil {
			writeJSON(w, http.StatusBadRequest, ReplyResult{Error: "请求数据格式错误：" + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, replyToThread(req))
	})

	return mux
}

// ============================================================
// 自测（开发用：go run . --selftest）
// ============================================================

func runSelfTest() int {
	type tc struct {
		name string
		ok   bool
	}
	var results []tc
	add := func(name string, ok bool) { results = append(results, tc{name, ok}) }

	add("auth", extractAuth(`var __U = {"uid":123,"auth":"abcd1234efgh"};`) == "abcd1234efgh")
	sample := "{data:{attachments:'fid~784~watermark~~aid~lsQ4-1hpq~ext~webp~url_utf8_org_name~avatar.png~path~mon_202612/17~url_dscp~~size~6904~name~lsQ4-1hpqK7ToS50-50.webp',attachments_check:'e481cb2d37780f74c6789f3202cdeb57',url:'mon_202612/17/lsQ4-1hpqK7ToS50-50.webp',isImg:'1'}}"
	j, jok := parseNgaJsonAttachmentResponse(sample)
	add("json parse", jok && strings.HasPrefix(j.Attachment, "fid~784~watermark~~aid~lsQ4-1hpq") && j.CheckCode == "e481cb2d37780f74c6789f3202cdeb57" && j.ImagePath == "mon_202612/17/lsQ4-1hpqK7ToS50-50.webp")
	oldText := `document.getElementById('vtfevgtrfeg0').src='./mon_202612/16/f0Q95-950xoKTtoS8w-9l.jpg?aid~950xoKTtoS8w-9l$0123456789abcdef0123456789abcdef$'`
	o, ook := parseNgaAttachmentResponse(oldText)
	add("old parse", ook && o.Attachment == "aid~950xoKTtoS8w-9l" && o.ImagePath == "mon_202612/16/f0Q95-950xoKTtoS8w-9l.jpg")
	add("url", buildNgaImageURL("./mon_202501/01/abc.png") == "https://img.nga.cn/attachments/mon_202501/01/abc.png")
	fid, auth := extractThreadIdentity(`<script>var __U={"action":"reply","fid":784,"auth":"040203ca6aee19a6"}</script>`)
	add("identity", fid == "784" && auth == "040203ca6aee19a6")
	body, _ := url.ParseQuery(buildReplyBody("1", "784", "正文 & 符号", []Attachment{{"aid~a", "c1"}, {"aid~b", "c2"}}))
	add("reply body", body.Get("action") == "reply" && body.Get("post_content") == "正文 & 符号" && body.Get("attachments") == "aid~a\taid~b\t" && body.Get("attachments_check") == "c1\tc2\t")
	okHTML := `<script>window.script_muti_get_var_store={"data":{"__MESSAGE":{"0":"","1":"发贴完毕","6":"/read.php?tid=47008305&_ff=784&page=e#pid887151601Anchor"}}}</script>`
	r1 := interpretReplyResponse(200, okHTML, "")
	add("reply ok", r1.OK && r1.PID == "887151601")
	r2 := interpretReplyResponse(200, `<script>script_muti_get_var_store({"data":{"__MESSAGE":["error","您两次发帖时间间隔过短，请稍后再试"]}})</script>`, "")
	add("reply fail msg", !r2.OK && strings.Contains(r2.Error, "间隔过短"))
	r3 := interpretReplyResponse(200, "<html>您需要登录后才能回复</html>", "")
	add("reply login", !r3.OK && strings.Contains(r3.Error, "登录态已失效"))
	r4 := interpretReplyResponse(302, "", "https://bbs.nga.cn/read.php?tid=123&pid=987654")
	add("reply 3xx", r4.OK && r4.PID == "987654")

	lc1, lu1, lcid1, lok1 := extractLoginCookie([]map[string]any{
		{"name": "ngaPassportUid", "value": "guest06b2522622edfe"},
		{"name": "ngaPassportUid", "value": "123456"},
		{"name": "ngaPassportCid", "value": "cid999"},
	})
	add("login cookie duplicate uid", lok1 && lu1 == "123456" && lcid1 == "cid999" &&
		strings.Count(lc1, "ngaPassportUid=") == 1 && strings.Contains(lc1, "ngaPassportUid=123456"))
	_, lu2, _, lok2 := extractLoginCookie([]map[string]any{{"name": "ngaPassportUid", "value": "guestabc"}})
	add("login cookie guest only", !lok2 && lu2 == "")

	failed := 0
	for _, t := range results {
		if t.ok {
			fmt.Println("PASS", t.name)
		} else {
			fmt.Println("FAIL", t.name)
			failed++
		}
	}
	fmt.Printf("%d passed, %d failed\n", len(results)-failed, failed)
	return failed
}

func main() {
	for _, arg := range os.Args[1:] {
		if arg == "--selftest" {
			os.Exit(runSelfTest())
		}
	}

	addr := fmt.Sprintf("127.0.0.1:%d", port)
	pageURL := fmt.Sprintf("http://%s/", addr)
	srv := &http.Server{Handler: newMux()}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		if healthOK() {
			// 工具已在运行，直接打开页面
			openBrowser(pageURL)
			return
		}
		messageBox("NGA图床上传工具", fmt.Sprintf("启动失败：无法监听本机端口 %d。\n\n%v", port, err))
		return
	}
	go func() {
		time.Sleep(150 * time.Millisecond)
		openBrowser(pageURL)
	}()
	if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
		messageBox("NGA图床上传工具", "运行出错："+err.Error())
	}
}
