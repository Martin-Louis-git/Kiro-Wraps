/**
 * FanIdentity.tsx
 * ---------------
 * Shareable "Bundesliga Wrapped" fan identity card.
 * Accepts any user record from UserPicker (or falls back to a demo user).
 * Fetches a Bedrock-generated persona bio from the proxy; falls back to
 * a locally-computed persona when the proxy is unreachable.
 */

import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  Dimensions,
  Easing,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import seasonData from "./bayern_season_summary.json";
import type { SlimUser } from "./UserPicker";

// ─── Constants ────────────────────────────────────────────────────────────────

const BAYERN_RED = "#dc0a2d";
const DARK_BG    = "#0a0a0a";
const CARD_BG    = "#111827";
const PROXY_BASE = "http://192.168.178.37:8765";

// ─── Default demo user (shown when no user is selected) ──────────────────────

const DEFAULT_USER: SlimUser = {
  user_id:       "3FD84C5D…317C235",
  favorite_club: "FC Bayern München",
  country:       "DE",
  age_group:     "25-34",
  platform:      "iOS",
  month:         "2025-02",
  match_visits:  33,
  stats_count:   11,
  lineups_count: 10,
  ticker_count:  12,
};

// ─── Types ────────────────────────────────────────────────────────────────────

interface TopPlayer {
  player_id: string;
  name:      string;
  goals:     number;
  xG:        number;
  passes:    number;
}

interface PersonaData {
  persona_title:  string;
  persona_bio:    string;
  top_player:     TopPlayer;
  stats_badge:    string;
  lineups_badge:  string;
  ticker_badge:   string;
  match_visits:   number;
  age_group:      string;
  country:        string;
  favorite_club:  string;
  platform:       string;
  xG_efficiency:  number;
}

interface Props {
  /** User selected from UserPicker. Pass null to use the default demo user. */
  user:    SlimUser | null;
  onBack?: () => void;
}

// ─── Local fallback persona builder ──────────────────────────────────────────

function buildLocalPersona(user: SlimUser): PersonaData {
  const players   = (seasonData as any).players as any[];
  const topPlayer = [...players].sort((a, b) => b.goals - a.goals)[0];
  const teamXgEff = (seasonData as any).team_totals?.xG_efficiency ?? 0;

  const { match_visits: mc_total, stats_count: mc_stats,
          lineups_count: mc_lineups, ticker_count: mc_ticker,
          favorite_club: club, age_group, country, platform } = user;
  const short = club.split(" ").pop() ?? "Football";

  let persona_title: string;
  if (mc_stats >= 10 && mc_lineups >= 8)  persona_title = `${short} Tactical Mastermind`;
  else if (mc_stats >= 8)                 persona_title = "Stats Obsessed Supporter";
  else if (mc_lineups >= 8)               persona_title = "Formation Fanatic";
  else if (mc_ticker >= 20)               persona_title = "Live Match Devotee";
  else                                    persona_title = `Passionate ${short} Fan`;

  return {
    persona_title,
    persona_bio:
      `A dedicated ${club} supporter who dissects every formation and stat before the final whistle. ` +
      `Their match-center obsession puts them in the top tier of tactical fans.`,
    top_player: {
      player_id: topPlayer.player_id,
      name:      topPlayer.name,
      goals:     topPlayer.goals,
      xG:        topPlayer.xG,
      passes:    topPlayer.passes,
    },
    stats_badge:   `${mc_stats} Stats Views`,
    lineups_badge: `${mc_lineups} Lineup Views`,
    ticker_badge:  `${mc_ticker} Live Tickers`,
    match_visits:  mc_total,
    age_group, country, favorite_club: club, platform,
    xG_efficiency: teamXgEff,
  };
}

// ─── Shimmer ──────────────────────────────────────────────────────────────────

const Shimmer: React.FC<{ width: number | string; height: number; style?: object }> = ({
  width, height, style,
}) => {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 1, duration: 900, useNativeDriver: true, easing: Easing.inOut(Easing.ease) }),
        Animated.timing(anim, { toValue: 0, duration: 900, useNativeDriver: true, easing: Easing.inOut(Easing.ease) }),
      ])
    ).start();
  }, []);
  const opacity = anim.interpolate({ inputRange: [0, 1], outputRange: [0.3, 0.7] });
  return <Animated.View style={[{ width, height, borderRadius: 6, backgroundColor: "#374151", opacity }, style]} />;
};

// ─── StatBadge ────────────────────────────────────────────────────────────────

const StatBadge: React.FC<{ icon: string; value: string | number; label: string; accent?: string }> = ({
  icon, value, label, accent = BAYERN_RED,
}) => (
  <View style={[badge.wrap, { borderColor: accent }]}>
    <Text style={badge.icon}>{icon}</Text>
    <Text style={[badge.value, { color: accent }]}>{value}</Text>
    <Text style={badge.label}>{label}</Text>
  </View>
);

// ─── xG Efficiency bar ───────────────────────────────────────────────────────

const XGBar: React.FC<{ goals: number; xG: number }> = ({ goals, xG }) => {
  const anim = useRef(new Animated.Value(0)).current;
  const eff  = goals - xG;
  const pct  = Math.min(goals / (xG * 1.6 || 1), 1);

  useEffect(() => {
    Animated.timing(anim, {
      toValue: pct, duration: 1200, delay: 600,
      useNativeDriver: false, easing: Easing.out(Easing.cubic),
    }).start();
  }, [pct]);

  const barWidth = anim.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] });

  return (
    <View style={xgb.wrap}>
      <View style={xgb.row}>
        <Text style={xgb.label}>xG Efficiency</Text>
        <Text style={[xgb.value, { color: eff >= 0 ? "#22c55e" : "#ef4444" }]}>
          {eff >= 0 ? "+" : ""}{eff.toFixed(2)}
        </Text>
      </View>
      <View style={xgb.track}>
        <View style={[xgb.baseline, { left: `${(xG / (xG * 1.6 || 1)) * 100}%` }]} />
        <Animated.View style={[xgb.fill, { width: barWidth }]} />
      </View>
      <View style={xgb.row}>
        <Text style={xgb.sub}>{xG.toFixed(2)} xG</Text>
        <Text style={xgb.sub}>{goals} goals</Text>
      </View>
    </View>
  );
};

// ─── FanIdentity ─────────────────────────────────────────────────────────────

const FanIdentity: React.FC<Props> = ({ user, onBack }) => {
  const activeUser = user ?? DEFAULT_USER;

  const [persona, setPersona] = useState<PersonaData | null>(null);
  const [loading, setLoading] = useState(true);
  const [shared,  setShared]  = useState(false);

  const fadeAnim  = useRef(new Animated.Value(0)).current;
  const scaleAnim = useRef(new Animated.Value(0.92)).current;

  // Re-fetch whenever the selected user changes
  useEffect(() => {
    fadeAnim.setValue(0);
    scaleAnim.setValue(0.92);
    fetchPersona();
  }, [activeUser.user_id]);

  const fetchPersona = async () => {
    setLoading(true);
    setPersona(null);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${PROXY_BASE}/persona`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        // Send slim user fields the proxy understands
        body: JSON.stringify({
          user_id:      activeUser.user_id,
          favorite_club: activeUser.favorite_club,
          age_group:    activeUser.age_group,
          country:      activeUser.country,
          platform:     activeUser.platform,
          screen_view_match_center_total_count:   activeUser.match_visits,
          screen_view_match_center_stats_count:   activeUser.stats_count,
          screen_view_match_center_lineups_count: activeUser.lineups_count,
          screen_view_match_center_ticker_count:  activeUser.ticker_count,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: PersonaData = await res.json();
      setPersona(data);
    } catch {
      setPersona(buildLocalPersona(activeUser));
    } finally {
      setLoading(false);
      Animated.parallel([
        Animated.timing(fadeAnim,  { toValue: 1, duration: 600, useNativeDriver: true, easing: Easing.out(Easing.cubic) }),
        Animated.spring(scaleAnim, { toValue: 1, useNativeDriver: true, tension: 60, friction: 8 }),
      ]).start();
    }
  };

  // ── Share ─────────────────────────────────────────────────────────────────
  const handleShare = async () => {
    if (!persona) return;
    const p = persona.top_player;
    const xgEff = (p.goals - p.xG).toFixed(2);
    const text = [
      `🏆 My Bundesliga Wrapped 2024/25`,
      ``,
      `⚡ ${persona.persona_title}`,
      ``,
      `${persona.persona_bio}`,
      ``,
      `📊 My Season Stats`,
      `  ⚽ ${persona.match_visits} Match Center Visits`,
      `  📈 ${persona.stats_badge}`,
      `  🗂  ${persona.lineups_badge}`,
      ``,
      `🌟 Most-Viewed Player`,
      `  ${p.name} · ${p.goals} goals · xG ${p.xG} · +${xgEff} efficiency`,
      ``,
      `🔴 ${persona.favorite_club} · 2024/25`,
      `#BundesligaWrapped #Bundesliga`,
    ].join("\n");

    try {
      await Share.share({ message: text, title: "My Bundesliga Wrapped" });
    } catch { /* share sheet dismissed */ }
    setShared(true);
    setTimeout(() => setShared(false), 3000);
  };

  // ── Loading ───────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <View style={styles.screen}>
        {onBack && (
          <TouchableOpacity onPress={onBack} style={styles.backBtn} accessibilityRole="button">
            <Text style={styles.backBtnText}>‹ Back</Text>
          </TouchableOpacity>
        )}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Shimmer width={180} height={28} style={{ marginBottom: 8 }} />
            <Shimmer width={120} height={16} />
          </View>
          <View style={styles.divider} />
          <View style={{ gap: 8, marginBottom: 20, padding: 20 }}>
            <Shimmer width="100%" height={14} />
            <Shimmer width="85%"  height={14} />
            <Shimmer width="70%"  height={14} />
          </View>
          <View style={styles.badgeRow}>
            <Shimmer width={90} height={72} style={{ borderRadius: 12 }} />
            <Shimmer width={90} height={72} style={{ borderRadius: 12 }} />
            <Shimmer width={90} height={72} style={{ borderRadius: 12 }} />
          </View>
          <View style={styles.loadingLabel}>
            <Text style={styles.loadingText}>✦ Generating persona with AI…</Text>
          </View>
        </View>
      </View>
    );
  }

  if (!persona) return null;

  const p      = persona.top_player;
  const xgEff  = (p.goals - p.xG).toFixed(2);
  const effPos = p.goals - p.xG >= 0;

  // ── Card ──────────────────────────────────────────────────────────────────
  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      {/* Back button */}
      {onBack && (
        <TouchableOpacity onPress={onBack} style={styles.backBtn} accessibilityRole="button">
          <Text style={styles.backBtnText}>‹ Back to fans</Text>
        </TouchableOpacity>
      )}

      <Animated.View style={[styles.card, { opacity: fadeAnim, transform: [{ scale: scaleAnim }] }]}>

        {/* Club header */}
        <View style={styles.cardHeader}>
          <View style={styles.clubRow}>
            <View style={styles.clubBadge}>
              <Text style={styles.clubBadgeText}>
                {persona.favorite_club.split(" ").map(w => w[0]).join("").slice(0, 3).toUpperCase()}
              </Text>
            </View>
            <View>
              <Text style={styles.clubName}>{persona.favorite_club}</Text>
              <Text style={styles.seasonLabel}>2024/25 Season Wrapped</Text>
            </View>
          </View>
          <View style={styles.aiBadge}>
            <Text style={styles.aiBadgeText}>✦ AI Persona</Text>
          </View>
        </View>

        <View style={styles.divider} />

        {/* Persona */}
        <View style={styles.personaSection}>
          <Text style={styles.personaEyebrow}>YOUR FAN IDENTITY</Text>
          <Text style={styles.personaTitle}>{persona.persona_title}</Text>
          <Text style={styles.personaBio}>{persona.persona_bio}</Text>
        </View>

        <View style={styles.divider} />

        {/* Stats badges */}
        <Text style={styles.sectionLabel}>YOUR SEASON IN NUMBERS</Text>
        <View style={styles.badgeRow}>
          <StatBadge icon="📱" value={persona.match_visits}                    label="Match Visits"  accent={BAYERN_RED} />
          <StatBadge icon="📈" value={persona.stats_badge.split(" ")[0]}       label="Stats Views"   accent="#3b82f6" />
          <StatBadge icon="🗂"  value={persona.lineups_badge.split(" ")[0]}    label="Lineup Views"  accent="#8b5cf6" />
        </View>

        {/* Profile chips */}
        <View style={styles.chipRow}>
          {[
            { icon: "🌍", text: persona.country },
            { icon: "👤", text: persona.age_group },
            { icon: "📱", text: persona.platform },
          ].map(c => (
            <View key={c.text} style={styles.chip}>
              <Text style={styles.chipText}>{c.icon} {c.text}</Text>
            </View>
          ))}
        </View>

        <View style={styles.divider} />

        {/* Most-viewed player */}
        <Text style={styles.sectionLabel}>MOST-VIEWED PLAYER</Text>
        <View style={styles.playerCard}>
          <View style={styles.playerAvatar}>
            <Text style={styles.playerAvatarText}>
              {p.name.split(" ").pop()?.charAt(0).toUpperCase()}
            </Text>
          </View>
          <View style={styles.playerInfo}>
            <Text style={styles.playerName}>{p.name}</Text>
            <Text style={styles.playerSub}>{persona.favorite_club} · 2024/25</Text>
            <View style={styles.playerStatRow}>
              {[
                { val: String(p.goals),          lbl: "Goals" },
                { val: p.xG.toFixed(1),          lbl: "xG" },
                { val: `${effPos ? "+" : ""}${xgEff}`, lbl: "xG Eff", color: effPos ? "#22c55e" : "#ef4444" },
                { val: p.passes.toLocaleString(), lbl: "Passes" },
              ].map(s => (
                <View key={s.lbl} style={styles.playerStat}>
                  <Text style={[styles.playerStatVal, s.color ? { color: s.color } : {}]}>{s.val}</Text>
                  <Text style={styles.playerStatLbl}>{s.lbl}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>

        <XGBar goals={p.goals} xG={p.xG} />

        <View style={styles.effCallout}>
          <Text style={styles.effCalloutText}>
            🏆 Team xG Efficiency:{" "}
            <Text style={{ color: "#22c55e", fontWeight: "800" }}>
              +{persona.xG_efficiency.toFixed(2)}
            </Text>
            {"  "}— scored {persona.xG_efficiency.toFixed(1)} more goals than expected
          </Text>
        </View>

        <View style={styles.divider} />

        {/* Share */}
        <TouchableOpacity
          onPress={handleShare}
          style={[styles.shareBtn, shared && styles.shareBtnSuccess]}
          activeOpacity={0.85}
          accessibilityLabel="Share your Bundesliga Wrapped"
          accessibilityRole="button"
        >
          <View style={styles.shareBtnInner}>
            <View style={styles.igIcon}><Text style={styles.igIconText}>📸</Text></View>
            <View style={styles.shareBtnText}>
              <Text style={styles.shareBtnTitle}>
                {shared ? "✓ Shared!" : "Share to Instagram"}
              </Text>
              <Text style={styles.shareBtnSub}>
                {shared ? "Paste into your story" : "Share your Bundesliga Wrapped story"}
              </Text>
            </View>
            {!shared && <Text style={styles.shareBtnArrow}>›</Text>}
          </View>
        </TouchableOpacity>

        <View style={styles.footer}>
          <Text style={styles.footerText}>Powered by Amazon Bedrock · Bundesliga 2024/25</Text>
          <Text style={styles.footerHash}>#BundesligaWrapped</Text>
        </View>

      </Animated.View>
    </ScrollView>
  );
};

export default FanIdentity;

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen:        { flex: 1, backgroundColor: DARK_BG },
  scrollContent: { padding: 16, paddingBottom: 40 },

  backBtn:     { flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 4, marginBottom: 4 },
  backBtnText: { color: BAYERN_RED, fontSize: 15, fontWeight: "700" },

  card: {
    backgroundColor: CARD_BG, borderRadius: 20, overflow: "hidden",
    borderWidth: 1, borderColor: "rgba(220,10,45,0.3)",
    shadowColor: BAYERN_RED, shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2, shadowRadius: 12, elevation: 8,
  },

  cardHeader: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    padding: 20, backgroundColor: "rgba(220,10,45,0.06)",
  },
  clubRow:       { flexDirection: "row", alignItems: "center", gap: 12 },
  clubBadge:     { width: 44, height: 44, borderRadius: 22, backgroundColor: BAYERN_RED, alignItems: "center", justifyContent: "center" },
  clubBadgeText: { color: "#fff", fontSize: 11, fontWeight: "900", letterSpacing: 0.5 },
  clubName:      { color: "#f9fafb", fontSize: 15, fontWeight: "800" },
  seasonLabel:   { color: "#9ca3af", fontSize: 11, marginTop: 1 },
  aiBadge:       { backgroundColor: "rgba(220,10,45,0.15)", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(220,10,45,0.4)" },
  aiBadgeText:   { color: BAYERN_RED, fontSize: 10, fontWeight: "700", letterSpacing: 0.5 },

  divider: { height: 1, backgroundColor: "rgba(255,255,255,0.06)", marginHorizontal: 20 },

  personaSection: { padding: 20 },
  personaEyebrow: { color: BAYERN_RED, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginBottom: 6 },
  personaTitle:   { color: "#f9fafb", fontSize: 22, fontWeight: "900", lineHeight: 28, marginBottom: 12 },
  personaBio:     { color: "#d1d5db", fontSize: 14, lineHeight: 22 },

  sectionLabel: { color: "#6b7280", fontSize: 10, fontWeight: "700", letterSpacing: 1.2, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 10 },

  badgeRow: { flexDirection: "row", gap: 10, paddingHorizontal: 20, marginBottom: 12 },

  chipRow: { flexDirection: "row", gap: 8, paddingHorizontal: 20, marginBottom: 16, flexWrap: "wrap" },
  chip:    { backgroundColor: "#1f2937", borderRadius: 20, paddingHorizontal: 12, paddingVertical: 5 },
  chipText:{ color: "#9ca3af", fontSize: 12 },

  playerCard: { flexDirection: "row", gap: 14, paddingHorizontal: 20, marginBottom: 16, alignItems: "flex-start" },
  playerAvatar: {
    width: 56, height: 56, borderRadius: 28, backgroundColor: BAYERN_RED,
    alignItems: "center", justifyContent: "center",
    borderWidth: 2, borderColor: "rgba(220,10,45,0.4)",
  },
  playerAvatarText: { color: "#fff", fontSize: 22, fontWeight: "900" },
  playerInfo:       { flex: 1 },
  playerName:       { color: "#f9fafb", fontSize: 17, fontWeight: "800", marginBottom: 2 },
  playerSub:        { color: "#6b7280", fontSize: 11, marginBottom: 10 },
  playerStatRow:    { flexDirection: "row", gap: 12 },
  playerStat:       { alignItems: "center" },
  playerStatVal:    { color: "#f9fafb", fontSize: 16, fontWeight: "800" },
  playerStatLbl:    { color: "#6b7280", fontSize: 9, textTransform: "uppercase", letterSpacing: 0.5, marginTop: 1 },

  effCallout: {
    marginHorizontal: 20, marginBottom: 16,
    backgroundColor: "rgba(34,197,94,0.08)", borderRadius: 10, padding: 12,
    borderLeftWidth: 3, borderLeftColor: "#22c55e",
  },
  effCalloutText: { color: "#d1d5db", fontSize: 12, lineHeight: 18 },

  shareBtn: {
    marginHorizontal: 20, marginTop: 4, marginBottom: 12,
    borderRadius: 14, overflow: "hidden", backgroundColor: BAYERN_RED,
  },
  shareBtnSuccess: { backgroundColor: "#16a34a" },
  shareBtnInner:   { flexDirection: "row", alignItems: "center", padding: 16, gap: 12 },
  igIcon:          { width: 40, height: 40, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center" },
  igIconText:      { fontSize: 20 },
  shareBtnText:    { flex: 1 },
  shareBtnTitle:   { color: "#fff", fontSize: 15, fontWeight: "800" },
  shareBtnSub:     { color: "rgba(255,255,255,0.7)", fontSize: 11, marginTop: 1 },
  shareBtnArrow:   { color: "#fff", fontSize: 24, fontWeight: "300" },

  footer:     { alignItems: "center", paddingBottom: 20, gap: 4 },
  footerText: { color: "#4b5563", fontSize: 10 },
  footerHash: { color: BAYERN_RED, fontSize: 11, fontWeight: "700" },

  loadingLabel: { alignItems: "center", paddingVertical: 16 },
  loadingText:  { color: BAYERN_RED, fontSize: 12, fontStyle: "italic" },
});

const badge = StyleSheet.create({
  wrap:  { flex: 1, backgroundColor: "#1f2937", borderRadius: 12, padding: 12, alignItems: "center", borderWidth: 1 },
  icon:  { fontSize: 20, marginBottom: 4 },
  value: { fontSize: 22, fontWeight: "900" },
  label: { color: "#6b7280", fontSize: 9, textTransform: "uppercase", letterSpacing: 0.5, marginTop: 2, textAlign: "center" },
});

const xgb = StyleSheet.create({
  wrap:     { paddingHorizontal: 20, marginBottom: 12 },
  row:      { flexDirection: "row", justifyContent: "space-between", marginBottom: 4 },
  label:    { color: "#9ca3af", fontSize: 11, fontWeight: "600" },
  value:    { fontSize: 13, fontWeight: "800" },
  track:    { height: 6, backgroundColor: "#1f2937", borderRadius: 3, overflow: "visible", marginBottom: 4 },
  fill:     { height: "100%", backgroundColor: BAYERN_RED, borderRadius: 3 },
  baseline: { position: "absolute", top: -3, width: 2, height: 12, backgroundColor: "#fbbf24", borderRadius: 1 },
  sub:      { color: "#4b5563", fontSize: 10 },
});
