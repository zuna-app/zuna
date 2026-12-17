package api

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"zuna/server/internal/store"
)

// Pushes wake phones for new messages. A device registers the relay that
// reaches it (one this server allows), the relay's handle for it, and a key.
// A push carries only the group and message IDs, sealed with that key, so the
// relay, Apple and Google learn no more than that something arrived; the phone
// fetches the message itself.
//
// As in Telegram, a device that's in use shows the message itself, and the
// others wait while the person is on another device, or was in the last few
// minutes and more recently than on them: they're pushed 30 s later if the
// chat is still unread and the message still there. When a chat is read, or a
// message deleted or disappeared, the phones that showed a notification for it
// are told to clear it, in an alert their notification extension shows nothing for.
//
// iOS delivers a silent push when it likes, or never, as to an app its person
// closed, so each phone can also ask which chats it's still counted as showing
// (handleNotified) and clear the rest, whenever something does wake it. A chat
// read elsewhere and then written in again is one it still shows, so it's told
// when that was too, and clears what was sent before then.

const (
	maxPushHandle   = 4096
	maxMutedGroups  = 10_000
	pushTimeout     = 15 * time.Second
	pushConcurrency = 16
	// Past this a relay is far behind, and a notification is the one thing here that
	// can go missing: the message itself is waiting on the server.
	pushQueueLength = 4096
	// A relay restarting, or a request lost on the way, takes a push a moment later. One
	// that waited this long for an answer already isn't sent again: it may have arrived.
	pushRetryWithin = 10 * time.Second
	// After a push the relay didn't take however often it was sent, the ones behind it
	// are sent once each for this long, so they don't all wait as it did.
	pushTroubleFor = 30 * time.Second
	// Telegram's online_cloud_timeout_ms: being on another device this recently
	// still holds a device's notifications back.
	elsewhereRecently = 5 * time.Minute
	// Telegram's notify_cloud_delay_ms: how long they're held.
	defaultPushWait = 30 * time.Second
	// How long every notification waits, since nothing says who sent a message: long
	// enough for its sender's read, which their app sends at once, to arrive and spare
	// their own phones.
	defaultPushHold = 1500 * time.Millisecond
)

// pushLabel binds a sealed push to the registration it was sealed for.
func pushLabel(registration string) []byte { return []byte("zuna/push/v1|" + registration) }

func (s *Server) handleSetPush(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		Relay  string `json:"relay"`
		Handle string `json:"handle"`
		// The relay's handle for the phone's VoIP token, which calls ring through.
		CallHandle   string `json:"call_handle"`
		Key          []byte `json:"key"`
		Registration string `json:"registration"`
		// Chats whose calls don't ring the phone: PushKit's pushes can't be kept from ringing.
		Muted      []string         `json:"muted"`
		MutedUntil map[string]int64 `json:"muted_until"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	relay := strings.TrimRight(body.Relay, "/")
	if !slices.Contains(s.cfg.PushRelays, relay) {
		writeError(w, http.StatusBadRequest, "relay_not_allowed", "This server doesn't send notifications through that relay.")
		return
	}
	valid := body.Handle != "" && len(body.Handle) <= maxPushHandle && len(body.CallHandle) <= maxPushHandle && len(body.Key) == 32 &&
		store.ValidID(body.Registration) && len(body.Muted)+len(body.MutedUntil) <= maxMutedGroups
	muted := map[string]int64{}
	for _, groupID := range body.Muted {
		valid = valid && store.ValidID(groupID)
		muted[groupID] = 0
	}
	// Chats muted for a while, until a time in ms.
	for groupID, until := range body.MutedUntil {
		valid = valid && store.ValidID(groupID) && until > 0
		if _, forever := muted[groupID]; !forever {
			muted[groupID] = until
		}
	}
	if !valid {
		writeError(w, http.StatusBadRequest, "bad_request", "The notification registration isn't valid.")
		return
	}
	err := s.db.SetPushRegistration(r.Context(), store.PushRegistration{
		DeviceID:     sess.DeviceID,
		UserID:       sess.UserID,
		Relay:        relay,
		Handle:       body.Handle,
		CallHandle:   body.CallHandle,
		Key:          body.Key,
		Registration: body.Registration,
		Muted:        muted,
	})
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeOK(w)
}

func (s *Server) handleDeletePush(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	if err := s.db.DeletePushRegistration(r.Context(), sess.DeviceID, ""); err != nil {
		writeFailure(w, err)
		return
	}
	s.notified.forget(sess.DeviceID)
	writeOK(w)
}

// handleNotified lists the chats this phone still counts as showing a notification
// for: those it was pushed one for, or left to show one itself, and hasn't been
// told to clear. Whatever it shows for another chat was read elsewhere since, which
// the push that never reached it, or was handled first, would have said. Of those it
// lists, the ones read elsewhere before their newest message came are given with when,
// in ms by this server's clock, as that push would have said it: what the phone shows
// from before then was read too.
func (s *Server) handleNotified(w http.ResponseWriter, _ *http.Request, sess *store.Session) {
	groups, read := s.notified.list(sess.DeviceID)
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups, "read": read})
}

// pushMessage wakes the other members' phones for a new message, in the
// background, unless they're using them right now. Each phone hides what it
// shouldn't show itself, as only a device can tell what its person muted, or
// which of a channel's messages mention them.
func (s *Server) pushMessage(groupID string, message *store.Message) {
	if len(s.cfg.PushRelays) == 0 {
		return
	}
	sent := time.Now()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), pushTimeout)
		targets, err := s.db.PushTargets(ctx, groupID)
		cancel()
		if err != nil {
			slog.Warn("listing devices to notify", "error", err)
			return
		}
		for _, target := range targets {
			wait, inUse := s.hub.pushWait(target.UserID, target.DeviceID, s.pushWait())
			if inUse {
				// It shows the message itself, which a read elsewhere clears as it would one pushed.
				s.notified.add(target.DeviceID, groupID)
				continue
			}
			// Nothing says who sent it, so every notification waits a moment: a device that
			// sends reads at once, at its own message, which spares its person's phones.
			wait = max(wait, s.pushHold())
			send := func() {
				s.notified.add(target.DeviceID, groupID)
				s.push(target, pushAlert, map[string]string{"g": groupID, "m": message.ID}, collapseID(target.Key, message.ID))
			}
			if wait == 0 {
				// Read in the moment it took to find whom to push, there's nothing to say.
				if !s.waiting.readSince(groupID, target.UserID, sent) {
					send()
				}
				continue
			}
			s.waiting.hold(groupID, target.UserID, message.ID, sent, wait, func() {
				// Picked up meanwhile, the phone shows what's new itself.
				if _, inUse := s.hub.pushWait(target.UserID, target.DeviceID, 0); !inUse {
					send()
				}
			})
		}
	}()
}

// pushReaction wakes the phones of everyone who sees a message when someone reacts to it.
// Nothing says whose message it is, or whose reaction, so each phone looks for itself and
// shows it only on its own person's message: in an alert that shows nothing unless the
// phone's notification extension words it. It waits as a message's push does, and goes
// unsent if the chat is read, or the message deleted, meanwhile. A phone in use shows it
// itself. It counts nowhere as showing a notification for the chat, as most show none.
func (s *Server) pushReaction(members []string, change *store.ReactionChange) {
	if len(s.cfg.PushRelays) == 0 || len(members) == 0 || change == nil || change.Reaction == nil {
		return
	}
	groupID, messageID, reactionID := change.GroupID, change.MessageID, change.Reaction.ID
	sent := time.Now()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), pushTimeout)
		registrations, err := s.db.PushRegistrationsOf(ctx, members)
		cancel()
		if err != nil {
			slog.Warn("listing devices to tell of a reaction", "error", err)
			return
		}
		fields := map[string]string{"t": "react", "g": groupID, "m": messageID, "r": reactionID}
		for _, target := range registrations {
			wait, inUse := s.hub.pushWait(target.UserID, target.DeviceID, s.pushWait())
			if inUse {
				continue
			}
			s.waiting.hold(groupID, target.UserID, messageID, sent, max(wait, s.pushHold()), func() {
				if _, inUse := s.hub.pushWait(target.UserID, target.DeviceID, 0); !inUse {
					s.push(target, pushClear, fields, collapseID(target.Key, reactionID))
				}
			})
		}
	}()
}

func (s *Server) pushHold() time.Duration {
	if s.cfg.PushHold > 0 {
		return s.cfg.PushHold
	}
	return defaultPushHold
}

func (s *Server) pushWait() time.Duration {
	if s.cfg.PushWait > 0 {
		return s.cfg.PushWait
	}
	return defaultPushWait
}

// collapseID names a notification so a later push can replace it. It goes to the
// relay and Apple in the clear, so it's different for each phone: the same ID on
// several phones would show who received the same message. The phone can work it
// out from its own push key.
func collapseID(key []byte, messageID string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("zuna/push-collapse/v1|" + messageID))
	return hex.EncodeToString(mac.Sum(nil)[:16])
}

// pushRead tells someone's other phones that a chat was read, so they clear
// its notifications. Only phones that showed one for it are told. What was
// waiting for it isn't sent. The push says when, by this server's clock, as a
// message's time is: iOS may hand it over late, after a newer message's
// notification, which is then left alone.
func (s *Server) pushRead(userID, readingDevice, groupID string) {
	s.waiting.read(groupID, userID)
	// The phone that read it has cleared its own, so the next read elsewhere needn't wake it.
	s.notified.remove(readingDevice, groupID)
	at := store.Now()
	s.pushClearing([]string{userID}, readingDevice, groupID, map[string]string{"t": "read", "g": groupID, "a": strconv.FormatInt(at, 10)}, at, "")
}

// pushDeletion tells the members' phones that showed a notification for the
// chat that a message is gone, so they clear its notification.
func (s *Server) pushDeletion(members []string, groupID, messageID string) {
	s.waiting.deleted(groupID, messageID)
	s.pushClearing(members, "", groupID, map[string]string{"t": "delete", "g": groupID, "m": messageID}, 0, "")
}

// expiredPerPush is how long the list of a chat's disappeared messages one push names
// may be, commas included, so that it stays well inside what the relay takes once sealed.
const expiredPerPush = 600

// pushExpired tells the phones that showed a notification for a chat that its
// disappearing messages are gone, all of a chat's in as few pushes as fit.
func (s *Server) pushExpired(ctx context.Context, gone []store.MessageRef) {
	byGroup := map[string][]string{}
	var groups []string
	for _, message := range gone {
		s.waiting.deleted(message.GroupID, message.ID)
		if _, seen := byGroup[message.GroupID]; !seen {
			groups = append(groups, message.GroupID)
		}
		byGroup[message.GroupID] = append(byGroup[message.GroupID], message.ID)
	}
	if len(s.cfg.PushRelays) == 0 {
		return
	}
	for _, groupID := range groups {
		if !s.notified.anyForGroup(groupID) {
			continue
		}
		members, err := s.db.GroupMemberIDs(ctx, groupID)
		if err != nil {
			slog.Warn("listing whom to tell of disappeared messages", "error", err)
			continue
		}
		for _, ids := range listsOf(byGroup[groupID], expiredPerPush) {
			s.pushClearing(members, "", groupID, map[string]string{"t": "delete", "g": groupID, "m": ids}, 0, "")
		}
	}
}

// listsOf joins IDs with commas into lists no longer than limit, each with one at least.
func listsOf(ids []string, limit int) []string {
	var lists []string
	var current strings.Builder
	for _, id := range ids {
		if current.Len() > 0 && current.Len()+1+len(id) > limit {
			lists = append(lists, current.String())
			current.Reset()
		}
		if current.Len() > 0 {
			current.WriteByte(',')
		}
		current.WriteString(id)
	}
	if current.Len() > 0 {
		lists = append(lists, current.String())
	}
	return lists
}

// pushEdit tells the phones that showed a notification for a chat that a message in it was
// edited, under its own push's collapse ID, so that the notification shown for it takes the
// new words in its place. A phone showing none for it shows nothing.
func (s *Server) pushEdit(members []string, groupID, messageID string) {
	s.pushClearing(members, "", groupID, map[string]string{"t": "edit", "g": groupID, "m": messageID}, 0, messageID)
}

// pushClearing tells the phones that showed a notification for a chat to take it back, or
// change it, in an alert that the phone's notification extension shows nothing for: iOS
// hands a silent push over late or never. One that says the chat was read, at a time,
// leaves them counted as showing nothing for it. One about a message goes under the
// collapse ID of the message's own push.
func (s *Server) pushClearing(users []string, exceptDevice, groupID string, fields map[string]string, readAt int64, messageID string) {
	if len(s.cfg.PushRelays) == 0 || !s.notified.anyForGroup(groupID) {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), pushTimeout)
		registrations, err := s.db.PushRegistrationsOf(ctx, users)
		cancel()
		if err != nil {
			slog.Warn("listing devices to clear", "error", err)
			return
		}
		for _, target := range registrations {
			if target.DeviceID == exceptDevice || !s.notified.has(target.DeviceID, groupID) {
				continue
			}
			if readAt > 0 {
				s.notified.readElsewhere(target.DeviceID, groupID, readAt)
			}
			collapse := ""
			if messageID != "" {
				collapse = collapseID(target.Key, messageID)
			}
			s.push(target, pushClear, fields, collapse)
		}
	}()
}

type pushKind string

const (
	pushAlert      pushKind = "alert"
	pushBackground pushKind = "background"
	pushCall       pushKind = "call"
	// pushClear takes notifications back, in an alert the phone shows nothing for.
	pushClear pushKind = "clear"
)

type pushJob struct {
	target     store.PushRegistration
	kind       pushKind
	fields     map[string]string
	collapseID string
}

type relayPushData struct {
	R string `json:"r"`
	P string `json:"p"`
}

type relayPushBody struct {
	Handle     string        `json:"handle"`
	Type       pushKind      `json:"type"`
	Data       relayPushData `json:"data"`
	CollapseID string        `json:"collapse_id"`
}

func fnv32aString(s string) uint32 {
	const (
		offset32 = 2166136261
		prime32  = 16777619
	)
	h := uint32(offset32)
	for i := 0; i < len(s); i++ {
		h ^= uint32(s[i])
		h *= prime32
	}
	return h
}

// push sends one in the background. A phone's pushes go one after another, in the order
// they were made, so that a chat read right after its message arrived is cleared once
// the notification is there, not before. Phones share the senders between them.
func (s *Server) push(target store.PushRegistration, kind pushKind, fields map[string]string, collapseID string) {
	s.pushers.Do(func() {
		for _, queue := range s.pushQueues {
			go func() {
				for job := range queue {
					s.sendPush(job)
					s.pushing.Add(-1)
				}
			}()
		}
	})
	s.pushing.Add(1)
	select {
	case s.pushQueues[fnv32aString(target.DeviceID)%pushConcurrency] <- pushJob{target, kind, fields, collapseID}:
	default:
		s.pushing.Add(-1)
		slog.Warn("too many notifications waiting, so one was dropped", "relay", target.Relay)
	}
}

// How long a push the relay didn't take waits before it's sent again, each time.
var pushRetries = []time.Duration{time.Second, 3 * time.Second}

func (s *Server) sendPush(job pushJob) {
	target := job.target
	sealed, err := sealPush(target.Key, target.Registration, job.fields)
	if err != nil {
		slog.Warn("sealing a push", "error", err)
		return
	}
	body, _ := json.Marshal(relayPushBody{
		Handle:     target.Handle,
		Type:       job.kind,
		Data:       relayPushData{R: target.Registration, P: base64.StdEncoding.EncodeToString(sealed)},
		CollapseID: job.collapseID,
	})
	started := time.Now()
	for attempt := 0; ; attempt++ {
		status, err := s.postPush(target.Relay, body)
		if err == nil && status == http.StatusGone {
			// The relay says the phone can't be reached any more, such as after the app was deleted.
			s.notified.forget(target.DeviceID)
			if err := s.db.DeletePushRegistration(context.Background(), target.DeviceID, target.Handle); err != nil {
				slog.Warn("forgetting a phone that's gone", "error", err)
			}
			return
		}
		if err == nil && status < 300 {
			s.pushTrouble.Store(0)
			return
		}
		// Busy, restarting or out of reach, it may take it in a moment. Refused, it won't.
		passing := err != nil || status == http.StatusTooManyRequests || status >= 500
		if !passing || attempt == len(pushRetries) || time.Since(started) > pushRetryWithin || time.Now().UnixMilli() < s.pushTrouble.Load() {
			// The relay's own log only has what reached it and Apple then refused.
			slog.Warn("a push wasn't taken", "relay", target.Relay, "kind", job.kind, "status", status, "error", err, "tries", attempt+1)
			if passing {
				s.pushTrouble.Store(time.Now().Add(pushTroubleFor).UnixMilli())
			}
			return
		}
		time.Sleep(pushRetries[attempt])
	}
}

// postPush hands a push to a relay, and says what it answered.
func (s *Server) postPush(relay string, body []byte) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), pushTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, relay+"/v1/push", bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := s.pushClient.Do(request)
	if err != nil {
		return 0, err
	}
	io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	response.Body.Close()
	return response.StatusCode, nil
}

// finishPushes sends what was held back for people at another device, which nothing
// would send after a restart, and waits until ctx ends for every push on its way.
func (s *Server) finishPushes(ctx context.Context) {
	s.waiting.release()
	for s.pushing.Load() > 0 {
		select {
		case <-ctx.Done():
			return
		case <-time.After(20 * time.Millisecond):
		}
	}
}

// sealPush encrypts what a push says for one registration: AES-256-GCM, a
// random nonce before the ciphertext.
func sealPush(key []byte, registration string, fields map[string]string) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plaintext, _ := json.Marshal(fields)
	ns := aead.NonceSize()
	out := make([]byte, ns, ns+len(plaintext)+aead.Overhead())
	if _, err := rand.Read(out); err != nil {
		return nil, err
	}
	return aead.Seal(out, out, plaintext, pushLabel(registration)), nil
}

const notifiedShards = 64

type notifiedShard struct {
	mu    sync.RWMutex
	chats map[string]map[string]struct{}
	read  map[string]map[string]int64
}

// notifiedChats remembers which chats each phone was sent a notification for, or
// left to show one for itself, since it last cleared them, so clearing pushes only go
// where there's something to clear. A change is written to the database before
// anything acts on it, so a restart forgets none.
type notifiedChats struct {
	shards [notifiedShards]notifiedShard
	// groupCounts tracks how many devices currently have an active notification for each group,
	// letting pushClearing skip DB lookups for chats with zero notified phones.
	groupsMu    sync.RWMutex
	groupCounts map[string]int
	// save keeps a device's chats in the database.
	save func(deviceID string, groupIDs []string)
}

func (n *notifiedChats) shard(deviceID string) *notifiedShard {
	return &n.shards[fnv32aString(deviceID)&(notifiedShards-1)]
}

func (n *notifiedChats) adjustGroup(groupID string, delta int) {
	n.groupsMu.Lock()
	if n.groupCounts == nil {
		n.groupCounts = map[string]int{}
	}
	next := n.groupCounts[groupID] + delta
	if next <= 0 {
		delete(n.groupCounts, groupID)
	} else {
		n.groupCounts[groupID] = next
	}
	n.groupsMu.Unlock()
}

func (n *notifiedChats) anyForGroup(groupID string) bool {
	n.groupsMu.RLock()
	has := n.groupCounts[groupID] > 0
	n.groupsMu.RUnlock()
	return has
}

// restoreNotified reads which chats each phone was notified about before the server
// last stopped, and has every change after written down.
func (s *Server) restoreNotified(ctx context.Context) {
	kept, err := s.db.PushNotified(ctx)
	if err != nil {
		slog.Warn("loading which chats phones were notified about", "error", err)
	}
	s.notified.restore(kept)
	s.notified.save = func(deviceID string, groupIDs []string) {
		ctx, cancel := context.WithTimeout(context.Background(), pushTimeout)
		defer cancel()
		if err := s.db.SetPushNotified(ctx, deviceID, groupIDs); err != nil {
			slog.Warn("keeping which chats a phone was notified about", "error", err)
		}
	}
}

// restore takes what the database kept, as the server starts.
func (n *notifiedChats) restore(kept map[string][]string) {
	for i := range n.shards {
		n.shards[i].mu.Lock()
		n.shards[i].chats = nil
		n.shards[i].read = nil
		n.shards[i].mu.Unlock()
	}
	counts := map[string]int{}
	for deviceID, groupIDs := range kept {
		s := n.shard(deviceID)
		s.mu.Lock()
		if s.chats == nil {
			s.chats = map[string]map[string]struct{}{}
		}
		set := make(map[string]struct{}, len(groupIDs))
		for _, groupID := range groupIDs {
			if _, dup := set[groupID]; !dup {
				set[groupID] = struct{}{}
				counts[groupID]++
			}
		}
		s.chats[deviceID] = set
		s.mu.Unlock()
	}
	n.groupsMu.Lock()
	n.groupCounts = counts
	n.groupsMu.Unlock()
}

// keep writes a device's chats down. The caller holds s.mu, so a device's writes stay ordered
// without blocking unrelated devices in other shards.
func (n *notifiedChats) keep(s *notifiedShard, deviceID string) {
	if n.save == nil {
		return
	}
	groupIDs := make([]string, 0, len(s.chats[deviceID]))
	for groupID := range s.chats[deviceID] {
		groupIDs = append(groupIDs, groupID)
	}
	n.save(deviceID, groupIDs)
}

func (n *notifiedChats) add(deviceID, groupID string) {
	s := n.shard(deviceID)
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.chats[deviceID][groupID]; ok {
		return
	}
	if s.chats == nil {
		s.chats = map[string]map[string]struct{}{}
	}
	if s.chats[deviceID] == nil {
		s.chats[deviceID] = map[string]struct{}{}
	}
	s.chats[deviceID][groupID] = struct{}{}
	n.adjustGroup(groupID, 1)
	n.keep(s, deviceID)
}

func (n *notifiedChats) has(deviceID, groupID string) bool {
	s := n.shard(deviceID)
	s.mu.RLock()
	_, ok := s.chats[deviceID][groupID]
	s.mu.RUnlock()
	return ok
}

// list is a device's chats, in no order, and when those of them read elsewhere were.
func (n *notifiedChats) list(deviceID string) ([]string, map[string]int64) {
	s := n.shard(deviceID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	groupIDs := make([]string, 0, len(s.chats[deviceID]))
	read := map[string]int64{}
	for groupID := range s.chats[deviceID] {
		groupIDs = append(groupIDs, groupID)
		if at, ok := s.read[deviceID][groupID]; ok {
			read[groupID] = at
		}
	}
	return groupIDs, read
}

// remove is for a chat the device read itself: it shows nothing for it any more.
func (n *notifiedChats) remove(deviceID, groupID string) {
	s := n.shard(deviceID)
	s.mu.Lock()
	defer s.mu.Unlock()
	n.forgetRead(s, deviceID, groupID)
	n.drop(s, deviceID, groupID)
}

// readElsewhere is for a chat read on another of the person's devices, at a time: the
// device is told to clear it, and counts as showing nothing for it until its next message.
func (n *notifiedChats) readElsewhere(deviceID, groupID string, at int64) {
	s := n.shard(deviceID)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.read == nil {
		s.read = map[string]map[string]int64{}
	}
	if s.read[deviceID] == nil {
		s.read[deviceID] = map[string]int64{}
	}
	s.read[deviceID][groupID] = at
	n.drop(s, deviceID, groupID)
}

// drop takes a chat out of a device's. The caller holds s.mu.
func (n *notifiedChats) drop(s *notifiedShard, deviceID, groupID string) {
	if _, ok := s.chats[deviceID][groupID]; !ok {
		return
	}
	delete(s.chats[deviceID], groupID)
	if len(s.chats[deviceID]) == 0 {
		delete(s.chats, deviceID)
	}
	n.adjustGroup(groupID, -1)
	n.keep(s, deviceID)
}

// forgetRead forgets when a device's chat was read elsewhere. The caller holds s.mu.
func (n *notifiedChats) forgetRead(s *notifiedShard, deviceID, groupID string) {
	delete(s.read[deviceID], groupID)
	if len(s.read[deviceID]) == 0 {
		delete(s.read, deviceID)
	}
}

// forget drops what was sent to devices that are gone: signed out, removed,
// banned, or no longer reachable through their relay. Their registrations, which
// keep it in the database, went with them.
func (n *notifiedChats) forget(deviceIDs ...string) {
	for _, id := range deviceIDs {
		s := n.shard(id)
		s.mu.Lock()
		for groupID := range s.chats[id] {
			n.adjustGroup(groupID, -1)
		}
		delete(s.chats, id)
		delete(s.read, id)
		s.mu.Unlock()
	}
}

// waitingPushes are notifications held back while someone is on another
// device. Reading the chat or deleting the message lets them go unsent. They're
// kept in memory, so a server that's stopping sends them as it goes (release).
type waitingPushes struct {
	mu sync.Mutex
	// By group, then by user.
	chats map[string]map[string][]*waitingPush
	// When each person last read each chat, lately, by group and user: a chat
	// read before its push could be held has nothing to push.
	reads map[string]time.Time
	swept time.Time
}

// Longer than finding whom to push takes.
const readsKept = time.Minute

type waitingPush struct {
	messageID string
	timer     *time.Timer
	send      func()
}

// hold sends a push for a message sent at a time after a while, unless the chat
// is read or the message deleted first.
func (w *waitingPushes) hold(groupID, userID, messageID string, sent time.Time, wait time.Duration, send func()) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.reads[groupID+"|"+userID].After(sent) {
		return
	}
	if w.chats == nil {
		w.chats = map[string]map[string][]*waitingPush{}
	}
	if w.chats[groupID] == nil {
		w.chats[groupID] = map[string][]*waitingPush{}
	}
	push := &waitingPush{messageID: messageID, send: send}
	push.timer = time.AfterFunc(wait, func() {
		if w.take(groupID, userID, push) {
			send()
		}
	})
	w.chats[groupID][userID] = append(w.chats[groupID][userID], push)
}

// readSince reports whether someone read a chat after a time, of those read lately.
func (w *waitingPushes) readSince(groupID, userID string, sent time.Time) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.reads[groupID+"|"+userID].After(sent)
}

// take removes a push whose time has come, reporting whether it was still waiting.
func (w *waitingPushes) take(groupID, userID string, push *waitingPush) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	waiting := w.chats[groupID][userID]
	index := slices.Index(waiting, push)
	if index < 0 {
		return false
	}
	w.set(groupID, userID, slices.Delete(waiting, index, index+1))
	return true
}

// read lets go of what's waiting for someone in a chat they read.
func (w *waitingPushes) read(groupID, userID string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	now := time.Now()
	if w.reads == nil {
		w.reads = map[string]time.Time{}
	}
	w.reads[groupID+"|"+userID] = now
	if now.Sub(w.swept) > readsKept {
		w.swept = now
		for key, at := range w.reads {
			if now.Sub(at) > readsKept {
				delete(w.reads, key)
			}
		}
	}
	for _, push := range w.chats[groupID][userID] {
		push.timer.Stop()
	}
	w.set(groupID, userID, nil)
}

// deleted lets go of what's waiting for a message that's gone.
func (w *waitingPushes) deleted(groupID, messageID string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for userID, waiting := range w.chats[groupID] {
		w.set(groupID, userID, slices.DeleteFunc(waiting, func(push *waitingPush) bool {
			if push.messageID != messageID {
				return false
			}
			push.timer.Stop()
			return true
		}))
	}
}

// release sends everything that's waiting now, rather than when its time comes.
func (w *waitingPushes) release() {
	w.mu.Lock()
	var held []*waitingPush
	for groupID, users := range w.chats {
		for userID, waiting := range users {
			// One whose time came this moment is being sent already, and stays for that.
			w.set(groupID, userID, slices.DeleteFunc(waiting, func(push *waitingPush) bool {
				if !push.timer.Stop() {
					return false
				}
				held = append(held, push)
				return true
			}))
		}
	}
	w.mu.Unlock()
	for _, push := range held {
		push.send()
	}
}

// set replaces what's waiting for someone in a chat, dropping what's empty. The caller holds w.mu.
func (w *waitingPushes) set(groupID, userID string, waiting []*waitingPush) {
	if len(waiting) > 0 {
		w.chats[groupID][userID] = waiting
		return
	}
	delete(w.chats[groupID], userID)
	if len(w.chats[groupID]) == 0 {
		delete(w.chats, groupID)
	}
}
