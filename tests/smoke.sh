#!/usr/bin/env bash
#
# End-to-end smoke test for PulseBoard.
# Exercises every requirement in the task spec against a running instance
# (defaults to http://localhost:3000, started via `docker compose up`).
#
# Usage:
#   BASE_URL=http://localhost:3000 bash tests/smoke.sh
#
set -uo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
PASS=0
FAIL=0

# Extract a field from a JSON blob without requiring jq (falls back to a
# tiny python one-liner, which is available in virtually every environment
# this is likely to run in).
json_get() {
  python3 -c "import sys, json; d=json.loads(sys.argv[2]); print(d.get(sys.argv[1], ''))" "$1" "$2" 2>/dev/null
}

check() {
  local description="$1"
  local expected="$2"
  local actual="$3"
  if [ "$expected" == "$actual" ]; then
    echo "  [PASS] $description"
    PASS=$((PASS + 1))
  else
    echo "  [FAIL] $description (expected $expected, got $actual)"
    FAIL=$((FAIL + 1))
  fi
}

echo "=== PulseBoard smoke test against $BASE_URL ==="

echo ""
echo "-- Health check --"
HEALTH=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/health")
check "GET /health returns 200" "200" "$HEALTH"

echo ""
echo "-- Requirement 1 & API: User Login: Sessions & Authentication --"
LOGIN_A=$(curl -s -X POST "$BASE_URL/auth/login" -H 'Content-Type: application/json' -d '{"email":"alice@example.com","name":"Alice"}')
TOKEN_A=$(json_get session_token "$LOGIN_A")
USER_A=$(json_get user_id "$LOGIN_A")
check "Login returns a session_token" "1" "$([ -n "$TOKEN_A" ] && echo 1 || echo 0)"

LOGIN_B=$(curl -s -X POST "$BASE_URL/auth/login" -H 'Content-Type: application/json' -d '{"email":"bob@example.com","name":"Bob"}')
TOKEN_B=$(json_get session_token "$LOGIN_B")
USER_B=$(json_get user_id "$LOGIN_B")
check "Second user can also log in" "1" "$([ -n "$TOKEN_B" ] && echo 1 || echo 0)"

SESSION_CHECK=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/auth/session" -H "Authorization: Bearer $TOKEN_A")
check "GET /auth/session with valid token returns 200" "200" "$SESSION_CHECK"

NO_AUTH=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/auth/session")
check "GET /auth/session without token returns 401" "401" "$NO_AUTH"

echo ""
echo "-- Requirement 6: User Profiles (Hash) --"
PROFILE=$(curl -s "$BASE_URL/users/$USER_A" -H "Authorization: Bearer $TOKEN_A")
PROFILE_EMAIL=$(json_get email "$PROFILE")
check "Profile HGETALL returns correct email" "alice@example.com" "$PROFILE_EMAIL"

UPDATE=$(curl -s -X PUT "$BASE_URL/users/$USER_A" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d '{"role":"admin"}')
UPDATED_ROLE=$(json_get role "$UPDATE")
check "HSET partial update changes role" "admin" "$UPDATED_ROLE"

echo ""
echo "-- Requirement 4: Presence Tracking (Set) --"
ONLINE_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE_URL/presence/online" -H "Authorization: Bearer $TOKEN_A")
check "POST /presence/online returns 200" "200" "$ONLINE_CODE"

IS_ONLINE=$(curl -s "$BASE_URL/presence/$USER_A")
ONLINE_FLAG=$(json_get online "$IS_ONLINE")
check "SISMEMBER reports user as online" "True" "$ONLINE_FLAG"

echo ""
echo "-- Requirement 5: Workspace Membership (Set) --"
WORKSPACE=$(curl -s -X POST "$BASE_URL/workspaces" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d '{"name":"Ops Team"}')
WORKSPACE_ID=$(json_get id "$WORKSPACE")
check "Workspace creation returns an id" "1" "$([ -n "$WORKSPACE_ID" ] && echo 1 || echo 0)"

ADD_MEMBER=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE_URL/workspaces/$WORKSPACE_ID/members" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d "{\"user_id\":\"$USER_B\"}")
check "Adding a member returns 200" "200" "$ADD_MEMBER"

MEMBERS=$(curl -s "$BASE_URL/workspaces/$WORKSPACE_ID/members")
check "SMEMBERS includes the added user" "1" "$(echo "$MEMBERS" | grep -c "$USER_B")"

COMMON=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/workspaces/common/$USER_A/$USER_B")
check "SINTER common-workspaces endpoint returns 200" "200" "$COMMON"

echo ""
echo "-- Requirement 17: Transactions & Atomicity (MULTI/EXEC) --"
curl -s -o /dev/null -X POST "$BASE_URL/workspaces/$WORKSPACE_ID/invitations/$USER_B" -H "Authorization: Bearer $TOKEN_A"
ACCEPT=$(curl -s -X POST "$BASE_URL/workspaces/$WORKSPACE_ID/invitations/$USER_B/accept" -H "Authorization: Bearer $TOKEN_B")
ACCEPT_STATUS=$(json_get status "$ACCEPT")
check "Atomic invitation accept succeeds" "accepted" "$ACCEPT_STATUS"

DOUBLE_ACCEPT_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE_URL/workspaces/$WORKSPACE_ID/invitations/$USER_B/accept" -H "Authorization: Bearer $TOKEN_B")
check "Re-accepting an already-accepted invitation returns 409" "409" "$DOUBLE_ACCEPT_CODE"

echo ""
echo "-- Requirement 3: Activity Feed (List) --"
FEED=$(curl -s "$BASE_URL/feed/$USER_B")
check "Feed contains at least one event after joining a workspace" "1" "$(echo "$FEED" | grep -c "workspace")"

echo ""
echo "-- Requirement 7: Real-Time Messaging (Pub/Sub) & Requirement 8: Event Streaming --"
MSG_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE_URL/channels/general/messages" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d '{"text":"Deploy started"}')
check "Publishing a channel message returns 201" "201" "$MSG_CODE"

TYPING_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE_URL/channels/general/typing" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d '{"is_typing":true}')
check "Publishing a typing indicator returns 200" "200" "$TYPING_CODE"

echo ""
echo "-- Requirement 9 & API: Trending Channels: Sorted Sets --"
TRENDING_CODE=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/analytics/trending")
check "GET /analytics/trending returns 200" "200" "$TRENDING_CODE"

TRENDING=$(curl -s "$BASE_URL/analytics/trending")
check "trending:channels includes the 'general' channel" "1" "$(echo "$TRENDING" | grep -c general)"

REP=$(curl -s -X POST "$BASE_URL/users/$USER_A/reputation" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d '{"delta":5}')
REP_SCORE=$(json_get reputation "$REP")
check "ZINCRBY reputation returns updated score" "5" "$REP_SCORE"

echo ""
echo "-- Requirement 10: Distributed Locking --"
LOCK1=$(curl -s -X POST "$BASE_URL/locks/daily_digest/acquire" -H "Authorization: Bearer $TOKEN_A")
LOCK1_ACQUIRED=$(json_get acquired "$LOCK1")
OWNER_TOKEN=$(json_get owner_token "$LOCK1")
check "First lock acquisition succeeds" "True" "$LOCK1_ACQUIRED"

LOCK2_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE_URL/locks/daily_digest/acquire" -H "Authorization: Bearer $TOKEN_B")
check "Second concurrent lock acquisition is rejected (409)" "409" "$LOCK2_CODE"

RELEASE=$(curl -s -X POST "$BASE_URL/locks/daily_digest/release" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d "{\"owner_token\":\"$OWNER_TOKEN\"}")
RELEASED=$(json_get released "$RELEASE")
check "Lock release with correct owner token succeeds" "True" "$RELEASED"

echo ""
echo "-- Requirement 11: Approximate Analytics (HyperLogLog) --"
TODAY=$(date -u +%Y-%m-%d)
DAU=$(curl -s "$BASE_URL/analytics/dau/$TODAY")
DAU_COUNT=$(json_get approximate_unique_users "$DAU")
check "DAU count is >= 2 after 2 users were active" "1" "$([ "$DAU_COUNT" -ge 2 ] 2>/dev/null && echo 1 || echo 0)"

echo ""
echo "-- Requirement 12: Attendance & Binary Tracking (Bitmap) --"
MONTH=$(date -u +%Y-%m)
DAY=$(date -u +%-d)
ATTEND=$(curl -s "$BASE_URL/analytics/attendance/$USER_A/$MONTH/$DAY")
ATTEND_ACTIVE=$(json_get active "$ATTEND")
check "GETBIT shows today as an active day for user A" "True" "$ATTEND_ACTIVE"

echo ""
echo "-- Requirement 13: Geospatial Awareness (GEO) --"
GEO_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE_URL/geo/location" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d '{"longitude":78.486, "latitude":16.506}')
check "GEOADD via POST /geo/location returns 200" "200" "$GEO_CODE"

NEARBY=$(curl -s "$BASE_URL/geo/nearby?longitude=78.486&latitude=16.506&radius_km=10")
check "GEOSEARCH finds the user near their own location" "1" "$(echo "$NEARBY" | grep -c "$USER_A")"

echo ""
echo "-- Requirement 18: Background Job Queue (List) --"
JOB_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE_URL/jobs" -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' -d '{"type":"send_welcome_email","payload":{"to":"bob@example.com"}}')
check "Enqueueing a job returns 201" "201" "$JOB_CODE"

echo ""
echo "-- Requirement 2: API Rate Limiting --"
RL_HEADER=$(curl -s -D - -o /dev/null "$BASE_URL/health" | grep -i "X-RateLimit-Limit" | tr -d '\r')
check "Rate limit header is present" "1" "$([ -n "$RL_HEADER" ] && echo 1 || echo 0)"

echo ""
echo "=== Results: $PASS passed, $FAIL failed ==="
if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
exit 0
