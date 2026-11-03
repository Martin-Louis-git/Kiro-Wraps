/**
 * UserPicker.tsx
 * --------------
 * Lets the user browse and select a fan from the dataset.
 *
 * Flow:
 *   1. Loads club list + first page of users from GET /users
 *   2. Club filter chips at the top narrow the list
 *   3. Tapping a user card calls onSelect(user) → parent shows FanIdentity
 *
 * Falls back to a set of hardcoded demo users when the proxy is unreachable.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";

const PROXY_BASE = "http://192.168.178.37:8765";
const PAGE_SIZE  = 30;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SlimUser {
  user_id:       string;
  favorite_club: string;
  country:       string;
  age_group:     string;
  platform:      string;
  month:         string;
  match_visits:  number;
  stats_count:   number;
  lineups_count: number;
  ticker_count:  number;
}

interface Props {
  onSelect: (user: SlimUser) => void;
}

// ─── Fallback demo users (proxy offline) ─────────────────────────────────────

const DEMO_USERS: SlimUser[] = [
  { user_id: "demo-001", favorite_club: "FC Bayern München",    country: "DE", age_group: "25-34", platform: "iOS",     month: "2025-02", match_visits: 33, stats_count: 11, lineups_count: 10, ticker_count: 12 },
  { user_id: "demo-002", favorite_club: "Borussia Dortmund",    country: "DE", age_group: "18-24", platform: "Android", month: "2025-02", match_visits: 21, stats_count: 5,  lineups_count: 3,  ticker_count: 18 },
  { user_id: "demo-003", favorite_club: "Bayer 04 Leverkusen",  country: "DE", age_group: "35-44", platform: "iOS",     month: "2025-01", match_visits: 15, stats_count: 8,  lineups_count: 9,  ticker_count: 6  },
  { user_id: "demo-004", favorite_club: "RB Leipzig",           country: "AT", age_group: "25-34", platform: "Android", month: "2025-02", match_visits: 9,  stats_count: 2,  lineups_count: 1,  ticker_count: 7  },
  { user_id: "demo-005", favorite_club: "FC Bayern München",    country: "US", age_group: "18-24", platform: "iOS",     month: "2025-02", match_visits: 44, stats_count: 14, lineups_count: 12, ticker_count: 20 },
  { user_id: "demo-006", favorite_club: "Eintracht Frankfurt",  country: "DE", age_group: "45-54", platform: "Android", month: "2025-01", match_visits: 7,  stats_count: 1,  lineups_count: 2,  ticker_count: 4  },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

const FLAG: Record<string, string> = {
  DE: "🇩🇪", US: "🇺🇸", GB: "🇬🇧", AT: "🇦🇹", CH: "🇨🇭",
  FR: "🇫🇷", ES: "🇪🇸", IT: "🇮🇹", NL: "🇳🇱", PL: "🇵🇱",
};
const flag = (c: string) => FLAG[c] ?? "🌍";

function personaLabel(u: SlimUser): string {
  const short = u.favorite_club.split(" ").pop() ?? "Fan";
  if (u.stats_count >= 10 && u.lineups_count >= 8) return `${short} Tactical Mastermind`;
  if (u.stats_count >= 8)  return "Stats Obsessed Supporter";
  if (u.lineups_count >= 8) return "Formation Fanatic";
  if (u.ticker_count >= 20) return "Live Match Devotee";
  return `Passionate ${short} Fan`;
}

// ─── UserPicker ───────────────────────────────────────────────────────────────

const UserPicker: React.FC<Props> = ({ onSelect }) => {
  const [users,       setUsers]       = useState<SlimUser[]>([]);
  const [clubs,       setClubs]       = useState<string[]>([]);
  const [activeClub,  setActiveClub]  = useState<string | null>(null);
  const [search,      setSearch]      = useState("");
  const [loading,     setLoading]     = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [offline,     setOffline]     = useState(false);
  const [offset,      setOffset]      = useState(0);
  const [hasMore,     setHasMore]     = useState(true);
  const fetchingRef = useRef(false);

  const fetchUsers = useCallback(async (club: string | null, off: number, replace: boolean) => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    off === 0 ? setLoading(true) : setLoadingMore(true);

    try {
      const clubParam = club ? `&club=${encodeURIComponent(club)}` : "";
      const url = `${PROXY_BASE}/users?limit=${PAGE_SIZE}&offset=${off}${clubParam}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      setClubs(data.clubs ?? []);
      setHasMore(off + PAGE_SIZE < data.total);
      setUsers(prev => replace ? data.users : [...prev, ...data.users]);
      setOffset(off + PAGE_SIZE);
      setOffline(false);
    } catch {
      if (off === 0) {
        // First load failed — show demo data
        setUsers(DEMO_USERS);
        setClubs([...new Set(DEMO_USERS.map(u => u.favorite_club))].sort());
        setHasMore(false);
        setOffline(true);
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
      fetchingRef.current = false;
    }
  }, []);

  // Initial load
  useEffect(() => {
    fetchUsers(null, 0, true);
  }, []);

  // Club filter changed
  const handleClub = (club: string | null) => {
    setActiveClub(club);
    setOffset(0);
    setHasMore(true);
    fetchUsers(club, 0, true);
  };

  // Infinite scroll
  const handleEndReached = () => {
    if (!loadingMore && hasMore && !offline) {
      fetchUsers(activeClub, offset, false);
    }
  };

  // Client-side search filter on top of server results
  const visible = search.trim()
    ? users.filter(u =>
        u.user_id.toLowerCase().includes(search.toLowerCase()) ||
        u.country.toLowerCase().includes(search.toLowerCase()) ||
        u.age_group.toLowerCase().includes(search.toLowerCase())
      )
    : users;

  // ── Render ──────────────────────────────────────────────────────────────

  const renderUser = ({ item: u }: { item: SlimUser }) => (
    <TouchableOpacity
      style={s.card}
      onPress={() => onSelect(u)}
      activeOpacity={0.75}
      accessibilityRole="button"
      accessibilityLabel={`Select user ${u.user_id}, ${u.favorite_club}`}
    >
      {/* Avatar */}
      <View style={s.avatar}>
        <Text style={s.avatarText}>{u.favorite_club.charAt(0)}</Text>
      </View>

      {/* Info */}
      <View style={s.info}>
        <Text style={s.club} numberOfLines={1}>{u.favorite_club}</Text>
        <Text style={s.persona} numberOfLines={1}>{personaLabel(u)}</Text>
        <View style={s.chips}>
          <Text style={s.chip}>{flag(u.country)} {u.country}</Text>
          <Text style={s.chip}>👤 {u.age_group}</Text>
          <Text style={s.chip}>📱 {u.platform}</Text>
        </View>
      </View>

      {/* Stats */}
      <View style={s.stats}>
        <Text style={s.statVal}>{u.match_visits}</Text>
        <Text style={s.statLbl}>visits</Text>
      </View>

      <Text style={s.arrow}>›</Text>
    </TouchableOpacity>
  );

  return (
    <View style={s.screen}>
      {/* Header */}
      <View style={s.header}>
        <Text style={s.title}>Choose a Fan</Text>
        <Text style={s.subtitle}>
          {offline ? "⚠️ Demo mode — proxy offline" : `${users.length} fans loaded`}
        </Text>
      </View>

      {/* Search */}
      <View style={s.searchWrap}>
        <TextInput
          style={s.search}
          placeholder="Search by country, age group…"
          placeholderTextColor="#6b7280"
          value={search}
          onChangeText={setSearch}
          clearButtonMode="while-editing"
        />
      </View>

      {/* Club filter chips */}
      {clubs.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={s.filterRow}
          contentContainerStyle={s.filterContent}
        >
          <Pressable
            style={[s.filterChip, !activeClub && s.filterChipActive]}
            onPress={() => handleClub(null)}
          >
            <Text style={[s.filterChipText, !activeClub && s.filterChipTextActive]}>All</Text>
          </Pressable>
          {clubs.map(c => (
            <Pressable
              key={c}
              style={[s.filterChip, activeClub === c && s.filterChipActive]}
              onPress={() => handleClub(c)}
            >
              <Text
                style={[s.filterChipText, activeClub === c && s.filterChipTextActive]}
                numberOfLines={1}
              >
                {c.replace("FC ", "").replace("Borussia ", "").replace("Bayer 04 ", "")}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {/* List */}
      {loading ? (
        <View style={s.center}>
          <ActivityIndicator size="large" color="#dc0a2d" />
          <Text style={s.loadingText}>Loading fans…</Text>
        </View>
      ) : (
        <FlatList
          data={visible}
          keyExtractor={u => u.user_id}
          renderItem={renderUser}
          contentContainerStyle={s.list}
          onEndReached={handleEndReached}
          onEndReachedThreshold={0.3}
          ListFooterComponent={
            loadingMore
              ? <ActivityIndicator color="#dc0a2d" style={{ marginVertical: 16 }} />
              : null
          }
          ListEmptyComponent={
            <View style={s.center}>
              <Text style={s.emptyText}>No fans found</Text>
            </View>
          }
        />
      )}
    </View>
  );
};

export default UserPicker;

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  screen:   { flex: 1, backgroundColor: "#0a0a0a" },
  header:   { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 8 },
  title:    { color: "#f9fafb", fontSize: 22, fontWeight: "900" },
  subtitle: { color: "#6b7280", fontSize: 12, marginTop: 2 },

  searchWrap: { paddingHorizontal: 16, paddingBottom: 8 },
  search: {
    backgroundColor: "#1f2937", borderRadius: 10,
    paddingHorizontal: 14, paddingVertical: 10,
    color: "#f9fafb", fontSize: 14,
    borderWidth: 1, borderColor: "#374151",
  },

  filterRow:    { maxHeight: 44, marginBottom: 4 },
  filterContent:{ paddingHorizontal: 16, gap: 8, alignItems: "center" },
  filterChip:   { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20, backgroundColor: "#1f2937", borderWidth: 1, borderColor: "#374151" },
  filterChipActive: { backgroundColor: "#dc0a2d", borderColor: "#dc0a2d" },
  filterChipText:   { color: "#9ca3af", fontSize: 12, fontWeight: "600" },
  filterChipTextActive: { color: "#fff" },

  list: { paddingHorizontal: 16, paddingBottom: 32, gap: 10 },

  card: {
    flexDirection: "row", alignItems: "center",
    backgroundColor: "#111827", borderRadius: 14,
    padding: 14, gap: 12,
    borderWidth: 1, borderColor: "#1f2937",
  },
  avatar: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: "#dc0a2d",
    alignItems: "center", justifyContent: "center",
  },
  avatarText: { color: "#fff", fontSize: 18, fontWeight: "900" },

  info:    { flex: 1 },
  club:    { color: "#f9fafb", fontSize: 13, fontWeight: "800", marginBottom: 2 },
  persona: { color: "#dc0a2d", fontSize: 11, fontWeight: "600", marginBottom: 5 },
  chips:   { flexDirection: "row", gap: 6, flexWrap: "wrap" },
  chip:    { color: "#6b7280", fontSize: 10 },

  stats:   { alignItems: "center" },
  statVal: { color: "#f9fafb", fontSize: 16, fontWeight: "800" },
  statLbl: { color: "#6b7280", fontSize: 9, textTransform: "uppercase" },

  arrow: { color: "#374151", fontSize: 22 },

  center:      { flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 60 },
  loadingText: { color: "#6b7280", marginTop: 12, fontSize: 13 },
  emptyText:   { color: "#6b7280", fontSize: 14 },
});
