/**
 * FootballPitch.tsx
 * -----------------
 * Club-agnostic Bundesliga Wrapped interactive pitch.
 * Club name, color, and player clips are all derived at runtime from:
 *   • season_summary.json  (meta.club, meta.club_color, meta.club_code)
 *   • GET /clips on the proxy  (builds PLAYER_CLIPS dynamically)
 *
 * Tapping the ATTACK zone opens a full-screen video modal that:
 *   • Plays the top scorer's goal clip via the local proxy
 *   • Shows a club-colored progress bar
 *   • Overlays a dynamic caption fetched from Amazon Bedrock
 *   • Lets the user swipe through all players with clips
 *
 * Other zones show a stats bottom-sheet as before.
 *
 * Requires:  expo-av   (npx expo install expo-av)
 * Proxy:     python video_proxy.py  (must be running on same WiFi)
 */

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Dimensions,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { AVPlaybackStatus, ResizeMode, Video } from "expo-av";

import defaultSeasonData from "./bayern_season_summary.json";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SeasonData {
  meta:        { club: string; club_color: string; club_code: string; [k: string]: any };
  team_totals: { matches_played: number; total_goals: number; xG_efficiency: number; [k: string]: any };
  by_line:     Record<string, any>;
  players:     any[];
}

interface FootballPitchProps {
  /** Pass a dynamically loaded season JSON to switch clubs at runtime.
   *  Falls back to the bundled Bayern summary when omitted. */
  seasonData?: SeasonData;
}

// ─── Module-level color fallback (overridden per-component via props/inline) ──
// StyleSheet.create runs at module load time, so dynamic club colors must be
// applied via inline style overrides inside each component.
const DEFAULT_CLUB_COLOR = "#dc0a2d"; // Bayern Red — overridden at runtime

const SCREEN  = Dimensions.get("window");
const PITCH_W = SCREEN.width - 32;
const PITCH_H = PITCH_W * 1.55;

/**
 * ⚠️  Set this to your laptop's local IP (shown when video_proxy.py starts).
 *     Both phone and laptop must be on the same WiFi.
 */
const PROXY_BASE = "http://192.168.178.37:8765";

// ─── Types ────────────────────────────────────────────────────────────────────

type TacticalLine = "Goalkeeper" | "Defense" | "Midfield" | "Attack";

interface PlayerStat {
  player_id:    string;
  name:         string;
  line:         TacticalLine;
  playing_time: string;
  passes:       number;
  goals:        number;
  xG:           number;
  saves:        number;
  goalkeeper:   boolean;
}

interface LineStat {
  Passes: number;
  Goals:  number;
  xG:     number;
  Saves:  number;
}

type ClipMap = Record<string, string[]>;

// ─── Pitch layout constants ───────────────────────────────────────────────────

const LINE_COORDS: Record<TacticalLine, { x: number; y: number }[]> = {
  Goalkeeper: [{ x: 0.50, y: 0.92 }],
  Defense:    [{ x: 0.20, y: 0.76 }, { x: 0.38, y: 0.76 }, { x: 0.62, y: 0.76 }, { x: 0.80, y: 0.76 }],
  Midfield:   [{ x: 0.25, y: 0.55 }, { x: 0.42, y: 0.55 }, { x: 0.58, y: 0.55 }, { x: 0.75, y: 0.55 }],
  Attack:     [{ x: 0.25, y: 0.22 }, { x: 0.50, y: 0.18 }, { x: 0.75, y: 0.22 }],
};

const ZONE_BANDS: Record<TacticalLine, { top: number; bottom: number }> = {
  Attack:     { top: 0.00, bottom: 0.35 },
  Midfield:   { top: 0.35, bottom: 0.65 },
  Defense:    { top: 0.65, bottom: 0.88 },
  Goalkeeper: { top: 0.88, bottom: 1.00 },
};

const ZONE_COLOR: Record<TacticalLine, string> = {
  Attack:     "rgba(220,38,38,0.18)",
  Midfield:   "rgba(234,179,8,0.18)",
  Defense:    "rgba(59,130,246,0.18)",
  Goalkeeper: "rgba(34,197,94,0.18)",
};

/** Build zone accent map — Attack uses the club color, others are fixed. */
function makeZoneAccent(clubColor: string): Record<TacticalLine, string> {
  return {
    Attack:     clubColor,
    Midfield:   "#ca8a04",
    Defense:    "#2563eb",
    Goalkeeper: "#16a34a",
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function buildClipMap(players: PlayerStat[], proxyBase: string): Promise<ClipMap> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`${proxyBase}/clips`, { signal: controller.signal });
    clearTimeout(timer);
    const clips: { filename: string; url: string }[] = await res.json();
    const filenames = clips.map(c => c.filename);

    const map: ClipMap = {};
    for (const player of players) {
      const nameParts = player.name
        .replace(/[äöüÄÖÜß]/g, c =>
          ({ ä:"ae",ö:"oe",ü:"ue",Ä:"Ae",Ö:"Oe",Ü:"Ue",ß:"ss" }[c] ?? c))
        .split(/\s+/)
        .filter(p => p.length > 2);
      const matched = filenames.filter(f =>
        nameParts.some(part => f.toLowerCase().includes(part.toLowerCase()))
      );
      if (matched.length > 0) map[player.player_id] = matched;
    }
    return map;
  } catch {
    return {};
  }
}

function proxyUrl(filename: string): string {
  return `${PROXY_BASE}/play/${encodeURIComponent(filename)}`;
}

function hasClip(pid: string, clipMap: ClipMap): boolean {
  return pid in clipMap && clipMap[pid].length > 0;
}

function topN(players: PlayerStat[], line: TacticalLine, n: number): PlayerStat[] {
  return players.filter(p => p.line === line && p.passes > 0)
    .sort((a, b) => b.passes - a.passes).slice(0, n);
}

// ─── Bedrock caption fetcher ──────────────────────────────────────────────────

const _captionCache: Record<string, string> = {};

async function fetchCaption(playerId: string): Promise<string> {
  if (_captionCache[playerId]) return _captionCache[playerId];
  try {
    const res = await fetch(`${PROXY_BASE}/caption`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ player_id: playerId }),
    });
    const data = await res.json();
    const caption = data.caption ?? "";
    _captionCache[playerId] = caption;
    return caption;
  } catch {
    return "";
  }
}

// ─── AttackVideoModal ─────────────────────────────────────────────────────────

interface AttackVideoModalProps {
  players:   PlayerStat[];
  clipMap:   ClipMap;
  clubColor: string;
  onClose:   () => void;
}

const AttackVideoModal: React.FC<AttackVideoModalProps> = ({ players, clipMap, clubColor, onClose }) => {
  const [playerIdx, setPlayerIdx] = useState(0);
  const [clipIdx,   setClipIdx]   = useState(0);
  const [caption,   setCaption]   = useState("");
  const [captionVisible, setCaptionVisible] = useState(false);

  // Playback state
  const [progress,    setProgress]    = useState(0);
  const [duration,    setDuration]    = useState(0);
  const [isPlaying,   setIsPlaying]   = useState(true);
  const [isBuffering, setIsBuffering] = useState(true);
  const [loadError,   setLoadError]   = useState(false);

  const videoRef     = useRef<Video>(null);
  const progressAnim = useRef(new Animated.Value(0)).current;
  const captionAnim  = useRef(new Animated.Value(0)).current;
  const captionSlide = useRef(new Animated.Value(30)).current;

  const currentPlayer = players[playerIdx];
  const clips         = clipMap[currentPlayer?.player_id] ?? [];
  const currentClip   = clips[clipIdx];

  // Fetch Bedrock caption whenever player changes
  useEffect(() => {
    if (!currentPlayer) return;
    setCaptionVisible(false);
    captionAnim.setValue(0);
    captionSlide.setValue(30);
    setCaption("");

    fetchCaption(currentPlayer.player_id).then(text => {
      if (!text) return;
      setCaption(text);
      // Animate caption in after 1.2 s
      setTimeout(() => {
        setCaptionVisible(true);
        Animated.parallel([
          Animated.timing(captionAnim,  { toValue: 1, duration: 600, useNativeDriver: true, easing: Easing.out(Easing.cubic) }),
          Animated.timing(captionSlide, { toValue: 0, duration: 600, useNativeDriver: true, easing: Easing.out(Easing.cubic) }),
        ]).start();
      }, 1200);
    });
  }, [playerIdx]);

  // Reset clip index when player changes
  useEffect(() => {
    setClipIdx(0);
    setProgress(0);
    setDuration(0);
    setIsBuffering(true);
    setLoadError(false);
    progressAnim.setValue(0);
  }, [playerIdx]);

  // Reset on clip change
  useEffect(() => {
    setProgress(0);
    setDuration(0);
    setIsBuffering(true);
    setLoadError(false);
    progressAnim.setValue(0);
  }, [clipIdx]);

  const handleStatus = useCallback((status: AVPlaybackStatus) => {
    if (!status.isLoaded) {
      if ((status as any).error) setLoadError(true);
      return;
    }
    setIsBuffering(status.isBuffering ?? false);
    setIsPlaying(status.isPlaying ?? false);
    const dur = status.durationMillis ?? 0;
    const pos = status.positionMillis ?? 0;
    setDuration(dur);
    const pct = dur > 0 ? pos / dur : 0;
    setProgress(pct);
    Animated.timing(progressAnim, {
      toValue: pct, duration: 200, useNativeDriver: false,
    }).start();
    if (status.didJustFinish) {
      // Auto-advance to next clip or next player
      if (clipIdx < clips.length - 1) {
        setClipIdx(c => c + 1);
      } else if (playerIdx < players.length - 1) {
        setPlayerIdx(p => p + 1);
      } else {
        videoRef.current?.replayAsync();
      }
    }
  }, [clipIdx, clips.length, playerIdx, players.length]);

  const togglePlay = async () => {
    if (!videoRef.current) return;
    isPlaying ? await videoRef.current.pauseAsync() : await videoRef.current.playAsync();
  };

  const fmt = (ms: number) => {
    const s = Math.floor(ms / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  const progressWidth = progressAnim.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] });
  const thumbLeft     = progressAnim.interpolate({ inputRange: [0, 1], outputRange: [0, SCREEN.width - 44] });

  if (!currentPlayer || !currentClip) return null;

  const xgEff  = currentPlayer.goals - currentPlayer.xG;
  const effSign = xgEff >= 0 ? "+" : "";

  return (
    <Modal visible transparent={false} animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={vs.screen}>

        {/* ── Video ── */}
        <View style={vs.videoWrap}>
          {loadError ? (
            <View style={vs.errorBox}>
              <Text style={vs.errorIcon}>⚠️</Text>
              <Text style={vs.errorText}>Could not load clip.{"\n"}Is the proxy running?</Text>
              <Text style={vs.errorHint}>{PROXY_BASE}</Text>
            </View>
          ) : (
            <Video
              ref={videoRef}
              source={{ uri: proxyUrl(currentClip) }}
              style={vs.video}
              resizeMode={ResizeMode.COVER}
              shouldPlay
              isLooping={false}
              onPlaybackStatusUpdate={handleStatus}
              onError={() => setLoadError(true)}
              accessibilityLabel={`Goal clip: ${currentPlayer.name}`}
            />
          )}

          {/* Buffering spinner */}
          {isBuffering && !loadError && (
            <View style={vs.bufferOverlay}>
              <View style={vs.spinner}>
                <Text style={vs.spinnerText}>⚽</Text>
              </View>
              <Text style={vs.bufferLabel}>Loading…</Text>
            </View>
          )}

          {/* ── Top bar ── */}
          <View style={vs.topBar}>
            <Pressable onPress={onClose} style={vs.closeBtn} accessibilityLabel="Close video">
              <Text style={vs.closeBtnText}>✕</Text>
            </Pressable>
            <View style={vs.playerBadge}>
              <Text style={vs.playerName}>{currentPlayer.name}</Text>
              <Text style={vs.playerSub}>
                ⚽ {currentPlayer.goals} goals · xG {currentPlayer.xG.toFixed(2)}
              </Text>
            </View>
            {/* Attack zone pill */}
            <View style={vs.zonePill}>
              <Text style={vs.zonePillText}>ATTACK</Text>
            </View>
          </View>

          {/* ── Bedrock caption overlay ── */}
          {captionVisible && caption !== "" && (
            <Animated.View
              style={[
                vs.captionWrap,
                { opacity: captionAnim, transform: [{ translateY: captionSlide }] },
              ]}
              accessibilityLabel={`AI caption: ${caption}`}
            >
              <View style={vs.captionInner}>
                <Text style={vs.captionBadge}>✦ AI</Text>
                <Text style={vs.captionText}>{caption}</Text>
              </View>
            </Animated.View>
          )}

          {/* ── Stat chips (always visible) ── */}
          <View style={vs.statChips}>
            <View style={vs.chip}>
              <Text style={vs.chipVal}>{currentPlayer.goals}</Text>
              <Text style={vs.chipLbl}>Goals</Text>
            </View>
            <View style={vs.chip}>
              <Text style={vs.chipVal}>{currentPlayer.xG.toFixed(1)}</Text>
              <Text style={vs.chipLbl}>xG</Text>
            </View>
            <View style={[vs.chip, { borderColor: xgEff >= 0 ? "#22c55e" : "#ef4444" }]}>
              <Text style={[vs.chipVal, { color: xgEff >= 0 ? "#22c55e" : "#ef4444" }]}>
                {effSign}{xgEff.toFixed(2)}
              </Text>
              <Text style={vs.chipLbl}>xG Eff</Text>
            </View>
          </View>

          {/* ── Progress bar + controls ── */}
          <View style={vs.controls}>
            {/* Track */}
            <View style={vs.track}>
              <Animated.View style={[vs.fill, { width: progressWidth }]} />
              <Animated.View style={[vs.thumb, { left: thumbLeft }]} />
            </View>

            <View style={vs.controlRow}>
              <TouchableOpacity onPress={togglePlay} style={vs.playBtn}
                accessibilityLabel={isPlaying ? "Pause" : "Play"} accessibilityRole="button">
                <Text style={vs.playBtnText}>{isPlaying ? "⏸" : "▶"}</Text>
              </TouchableOpacity>
              <Text style={vs.timeText}>
                {fmt(progress * duration)} / {fmt(duration)}
              </Text>
              <Text style={vs.clipName} numberOfLines={1}>
                {currentClip.replace(/^9x16_|\.mp4$/g, "").slice(0, 28)}
              </Text>
            </View>
          </View>
        </View>

        {/* ── Player selector ── */}
        <View style={vs.playerSelector}>
          <Text style={vs.selectorTitle}>Attack Line</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {players.map((p, idx) => (
              <TouchableOpacity
                key={p.player_id}
                onPress={() => setPlayerIdx(idx)}
                style={[vs.playerChip, idx === playerIdx && vs.playerChipActive]}
                accessibilityLabel={`${p.name}, ${p.goals} goals`}
                accessibilityRole="button"
              >
                <View style={[vs.playerDot, { backgroundColor: idx === playerIdx ? clubColor : "#374151" }]}>
                  <Text style={vs.playerDotText}>{p.name.charAt(0)}</Text>
                </View>
                <Text style={[vs.playerChipName, idx === playerIdx && vs.playerChipNameActive]}
                  numberOfLines={1}>
                  {p.name.split(" ").pop()}
                </Text>
                <Text style={vs.playerChipGoals}>⚽{p.goals}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>

        {/* ── Clip selector (if multiple clips) ── */}
        {clips.length > 1 && (
          <View style={vs.clipSelector}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {clips.map((clip, idx) => (
                <TouchableOpacity
                  key={clip}
                  onPress={() => setClipIdx(idx)}
                  style={[vs.clipChip, idx === clipIdx && vs.clipChipActive]}
                  accessibilityRole="button"
                >
                  <Text style={[vs.clipChipText, idx === clipIdx && vs.clipChipTextActive]}
                    numberOfLines={1}>
                    🎬 {clip.replace(/^9x16_|\.mp4$/g, "").slice(0, 22)}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        )}
      </View>
    </Modal>
  );
};

// ─── StatsBottomSheet (non-Attack zones) ─────────────────────────────────────

interface StatsSheetProps {
  line:       TacticalLine;
  stats:      LineStat;
  players:    PlayerStat[];
  zoneAccent: Record<TacticalLine, string>;
  onClose:    () => void;
}

const StatsBottomSheet: React.FC<StatsSheetProps> = ({ line, stats, players, zoneAccent, onClose }) => {
  const accent      = zoneAccent[line];
  const linePlayers = players.filter(p => p.line === line && p.passes > 0)
    .sort((a, b) => b.goals - a.goals);

  return (
    <View style={bs.container}>
      <View style={[bs.header, { borderLeftColor: accent }]}>
        <Text style={bs.title}>{line} Line</Text>
        <Pressable onPress={onClose} style={bs.closeBtn} accessibilityLabel="Close">
          <Text style={bs.closeBtnText}>✕</Text>
        </Pressable>
      </View>

      <View style={bs.statRow}>
        {[
          { label: "Goals",  value: String(stats.Goals) },
          { label: "Passes", value: stats.Passes.toLocaleString() },
          { label: "xG",     value: stats.xG.toFixed(1) },
          ...(line === "Goalkeeper" ? [{ label: "Saves", value: String(stats.Saves) }] : []),
        ].map(s => (
          <View key={s.label} style={[bs.statBox, { borderColor: accent }]}>
            <Text style={[bs.statVal, { color: accent }]}>{s.value}</Text>
            <Text style={bs.statLbl}>{s.label}</Text>
          </View>
        ))}
      </View>

      <Text style={bs.sectionLbl}>Players</Text>
      <ScrollView style={bs.list} showsVerticalScrollIndicator={false}>
        {linePlayers.slice(0, 8).map(p => (
          <View key={p.player_id} style={bs.playerRow}>
            <Text style={bs.playerName} numberOfLines={1}>{p.name}</Text>
            <Text style={bs.playerStat}>{p.goals}⚽</Text>
            <Text style={bs.playerStat}>{p.passes.toLocaleString()} pass</Text>
            <Text style={bs.playerStat}>{p.xG.toFixed(1)} xG</Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
};

// ─── PitchMarkings ────────────────────────────────────────────────────────────

const PitchMarkings: React.FC<{ w: number; h: number }> = ({ w, h }) => {
  const hw = w / 2;
  const pW = w * 0.52, pH = h * 0.16;
  const gW = w * 0.24, gH = h * 0.05;
  const cr = w * 0.14;
  return (
    <>
      <View style={[pm.line, { top: h / 2 - 1, left: 0, width: w, height: 2 }]} />
      <View style={[pm.circle, { width: cr * 2, height: cr * 2, borderRadius: cr, top: h / 2 - cr, left: hw - cr }]} />
      <View style={[pm.spot,   { top: h / 2 - 3, left: hw - 3 }]} />
      <View style={[pm.box,    { top: 0,    left: hw - pW / 2, width: pW, height: pH }]} />
      <View style={[pm.box,    { top: 0,    left: hw - gW / 2, width: gW, height: gH }]} />
      <View style={[pm.box,    { bottom: 0, left: hw - pW / 2, width: pW, height: pH }]} />
      <View style={[pm.box,    { bottom: 0, left: hw - gW / 2, width: gW, height: gH }]} />
    </>
  );
};

// ─── FootballPitch ────────────────────────────────────────────────────────────

const FootballPitch: React.FC<FootballPitchProps> = ({ seasonData: seasonProp }) => {
  const seasonData  = seasonProp ?? (defaultSeasonData as unknown as SeasonData);
  const CLUB_COLOR  = seasonData.meta?.club_color ?? DEFAULT_CLUB_COLOR;
  const CLUB_NAME   = seasonData.meta?.club       ?? "Bundesliga";
  const ZONE_ACCENT = makeZoneAccent(CLUB_COLOR);

  const players    = seasonData.players as PlayerStat[];
  const byLine     = seasonData.by_line as Record<TacticalLine, LineStat>;
  const teamTotals = seasonData.team_totals;

  const [zoneModal,  setZoneModal]  = useState<TacticalLine | null>(null);
  const [attackOpen, setAttackOpen] = useState(false);
  const [clipMap,    setClipMap]    = useState<ClipMap>({});

  // Build clip map dynamically from proxy on mount
  useEffect(() => {
    buildClipMap(players, PROXY_BASE).then(setClipMap);
  }, []);

  // Players with clips, sorted by goals desc
  const attackPlayers = players
    .filter(p => hasClip(p.player_id, clipMap))
    .sort((a, b) => b.goals - a.goals);

  const displayPlayers: Record<TacticalLine, PlayerStat[]> = {
    Goalkeeper: topN(players, "Goalkeeper", 1),
    Defense:    topN(players, "Defense",    4),
    Midfield:   topN(players, "Midfield",   4),
    Attack:     topN(players, "Attack",     3),
  };

  return (
    <View style={styles.screen}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={[styles.headerTitle, { color: CLUB_COLOR }]}>{CLUB_NAME}</Text>
        <Text style={styles.headerSub}>
          2024/25 · {teamTotals.matches_played} matches · {teamTotals.total_goals} goals
        </Text>
        <Text style={styles.headerHint}>Tap ATTACK zone to watch goal clips ▶</Text>
      </View>

      {/* Pitch */}
      <View style={[styles.pitch, { width: PITCH_W, height: PITCH_H }]}>
        <PitchMarkings w={PITCH_W} h={PITCH_H} />

        {/* Player icons */}
        {(Object.keys(displayPlayers) as TacticalLine[]).map(line =>
          displayPlayers[line].map((player, idx) => {
            const coords = LINE_COORDS[line][idx % LINE_COORDS[line].length];
            const cx = coords.x * PITCH_W;
            const cy = coords.y * PITCH_H;
            const short = player.name.split(" ").pop() ?? player.name;
            return (
              <View
                key={player.player_id}
                style={[
                  styles.icon,
                  {
                    left: cx - 18, top: cy - 18,
                    backgroundColor: player.goalkeeper ? "#16a34a" : CLUB_COLOR,
                    borderColor: hasClip(player.player_id, clipMap) ? "#fbbf24" : "#fff",
                    borderWidth: hasClip(player.player_id, clipMap) ? 2.5 : 2,
                  },
                ]}
                accessibilityLabel={`${player.name}, ${player.goals} goals`}
              >
                <Text style={styles.iconInitial}>{short.charAt(0).toUpperCase()}</Text>
                {player.goals > 0 && (
                  <View style={styles.goalBadge}>
                    <Text style={styles.goalBadgeText}>{player.goals}</Text>
                  </View>
                )}
                <Text style={styles.iconLabel} numberOfLines={1}>
                  {short.length > 7 ? short.slice(0, 6) + "." : short}
                </Text>
              </View>
            );
          })
        )}

        {/* Zone overlays */}
        {(Object.keys(ZONE_BANDS) as TacticalLine[]).map(line => {
          const band   = ZONE_BANDS[line];
          const top    = band.top    * PITCH_H;
          const height = (band.bottom - band.top) * PITCH_H;
          const stats  = byLine[line];
          const isAtk  = line === "Attack";

          return (
            <TouchableOpacity
              key={line}
              activeOpacity={0.7}
              onPress={() => isAtk ? setAttackOpen(true) : setZoneModal(line)}
              style={[
                styles.zone,
                {
                  top, height,
                  backgroundColor: ZONE_COLOR[line],
                  borderColor:     ZONE_ACCENT[line],
                },
              ]}
              accessibilityLabel={
                isAtk
                  ? `Attack zone. ${stats.Goals} goals. Tap to watch goal clips.`
                  : `${line} zone. ${stats.Goals} goals, ${stats.Passes} passes.`
              }
              accessibilityRole="button"
            >
              <View style={[styles.zonePill, { backgroundColor: ZONE_ACCENT[line] }]}>
                <Text style={styles.zonePillText}>
                  {line.toUpperCase()}{isAtk ? " ▶" : ""}
                </Text>
              </View>
              <View style={styles.zoneStats}>
                <Text style={[styles.zoneStat, { color: ZONE_ACCENT[line] }]}>⚽ {stats.Goals}</Text>
                <Text style={[styles.zoneStat, { color: ZONE_ACCENT[line] }]}>🎯 {stats.Passes.toLocaleString()}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Legend */}
      <View style={styles.legend}>
        {(Object.keys(ZONE_ACCENT) as TacticalLine[]).map(line => (
          <View key={line} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: ZONE_ACCENT[line] }]} />
            <Text style={styles.legendText}>{line}</Text>
          </View>
        ))}
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: "#fbbf24" }]} />
          <Text style={styles.legendText}>Has clip</Text>
        </View>
      </View>

      {/* Attack video modal */}
      {attackOpen && (
        <AttackVideoModal
          players={attackPlayers}
          clipMap={clipMap}
          clubColor={CLUB_COLOR}
          onClose={() => setAttackOpen(false)}
        />
      )}

      {/* Stats bottom-sheet for other zones */}
      <Modal
        visible={zoneModal !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setZoneModal(null)}
      >
        <Pressable style={styles.backdrop} onPress={() => setZoneModal(null)}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            {zoneModal && (
              <StatsBottomSheet
                line={zoneModal}
                stats={byLine[zoneModal]}
                players={players}
                zoneAccent={ZONE_ACCENT}
                onClose={() => setZoneModal(null)}
              />
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
};

export default FootballPitch;

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen:      { flex: 1, backgroundColor: "#0a0a0a", alignItems: "center", paddingTop: 16, paddingBottom: 24 },
  header:      { alignItems: "center", marginBottom: 12 },
  headerTitle: { color: DEFAULT_CLUB_COLOR, fontSize: 20, fontWeight: "800", letterSpacing: 0.5 },
  headerSub:   { color: "#9ca3af", fontSize: 12, marginTop: 2 },
  headerHint:  { color: "#fbbf24", fontSize: 11, marginTop: 4, fontStyle: "italic" },

  pitch: {
    borderRadius: 8, backgroundColor: "#166534",
    borderWidth: 2, borderColor: "rgba(255,255,255,0.25)",
    overflow: "hidden", position: "relative",
  },

  zone: {
    position: "absolute", left: 0, right: 0,
    borderTopWidth: 1, borderBottomWidth: 1, borderStyle: "dashed",
    flexDirection: "row", alignItems: "center",
    justifyContent: "space-between", paddingHorizontal: 10,
  },
  zonePill:     { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 },
  zonePillText: { color: "#fff", fontSize: 9, fontWeight: "700", letterSpacing: 1 },
  zoneStats:    { flexDirection: "row", gap: 8 },
  zoneStat:     { fontSize: 11, fontWeight: "700" },

  icon: {
    position: "absolute", width: 36, height: 36, borderRadius: 18,
    alignItems: "center", justifyContent: "center",
    shadowColor: "#000", shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.5, shadowRadius: 3, elevation: 4,
  },
  iconInitial: { color: "#fff", fontSize: 13, fontWeight: "800" },
  iconLabel: {
    position: "absolute", bottom: -16, color: "#fff", fontSize: 9, fontWeight: "600",
    textShadowColor: "#000", textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2,
    width: 50, textAlign: "center", left: -7,
  },
  goalBadge: {
    position: "absolute", top: -4, right: -4,
    backgroundColor: "#fbbf24", borderRadius: 8,
    minWidth: 16, height: 16, alignItems: "center", justifyContent: "center",
    paddingHorizontal: 2, borderWidth: 1, borderColor: "#fff",
  },
  goalBadgeText: { color: "#000", fontSize: 9, fontWeight: "800" },

  legend:     { flexDirection: "row", marginTop: 20, gap: 12, flexWrap: "wrap", justifyContent: "center" },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  legendDot:  { width: 10, height: 10, borderRadius: 5 },
  legendText: { color: "#d1d5db", fontSize: 11 },

  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "flex-end" },
  sheet:    { backgroundColor: "#111827", borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: 32, maxHeight: "70%" },
});

// Video modal styles
const vs = StyleSheet.create({
  screen:    { flex: 1, backgroundColor: "#000" },
  videoWrap: { width: SCREEN.width, height: SCREEN.width * (16 / 9), backgroundColor: "#000", position: "relative" },
  video:     { width: "100%", height: "100%" },

  errorBox:  { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  errorIcon: { fontSize: 40, marginBottom: 12 },
  errorText: { color: "#f9fafb", fontSize: 16, textAlign: "center", lineHeight: 24 },
  errorHint: { color: "#6b7280", fontSize: 11, marginTop: 8 },

  bufferOverlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.5)" },
  spinner:       { width: 56, height: 56, borderRadius: 28, backgroundColor: DEFAULT_CLUB_COLOR, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  spinnerText:   { fontSize: 24 },
  bufferLabel:   { color: "#fff", fontSize: 13 },

  topBar: {
    position: "absolute", top: 0, left: 0, right: 0,
    flexDirection: "row", alignItems: "flex-start",
    paddingTop: 48, paddingHorizontal: 16, paddingBottom: 12,
  },
  closeBtn:     { width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center", marginRight: 10 },
  closeBtnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  playerBadge:  { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6, borderLeftWidth: 3, borderLeftColor: DEFAULT_CLUB_COLOR },
  playerName:   { color: "#fff", fontSize: 15, fontWeight: "800" },
  playerSub:    { color: "#fbbf24", fontSize: 11, marginTop: 1 },
  zonePill:     { marginLeft: 8, backgroundColor: DEFAULT_CLUB_COLOR, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10 },
  zonePillText: { color: "#fff", fontSize: 9, fontWeight: "800", letterSpacing: 1 },

  // Bedrock caption
  captionWrap:  { position: "absolute", bottom: 110, left: 16, right: 16 },
  captionInner: {
    backgroundColor: "rgba(0,0,0,0.75)",
    borderLeftWidth: 3, borderLeftColor: DEFAULT_CLUB_COLOR,
    borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10,
  },
  captionBadge: { color: DEFAULT_CLUB_COLOR, fontSize: 9, fontWeight: "800", letterSpacing: 1, marginBottom: 3 },
  captionText:  { color: "#f9fafb", fontSize: 15, fontWeight: "700", lineHeight: 20 },

  // Stat chips
  statChips: { position: "absolute", bottom: 160, right: 12, gap: 6 },
  chip: {
    backgroundColor: "rgba(0,0,0,0.7)", borderRadius: 8,
    borderWidth: 1, borderColor: DEFAULT_CLUB_COLOR,
    paddingHorizontal: 10, paddingVertical: 5, alignItems: "center",
  },
  chipVal: { color: DEFAULT_CLUB_COLOR, fontSize: 14, fontWeight: "800" },
  chipLbl: { color: "#9ca3af", fontSize: 9, textTransform: "uppercase", letterSpacing: 0.5 },

  // Progress bar
  controls: {
    position: "absolute", bottom: 0, left: 0, right: 0,
    paddingHorizontal: 16, paddingBottom: 16,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  track: {
    height: 4, backgroundColor: "rgba(255,255,255,0.2)",
    borderRadius: 2, marginBottom: 10, overflow: "visible",
  },
  fill:  { height: "100%", backgroundColor: DEFAULT_CLUB_COLOR, borderRadius: 2 },
  thumb: {
    position: "absolute", top: -4,
    width: 12, height: 12, borderRadius: 6,
    backgroundColor: DEFAULT_CLUB_COLOR, borderWidth: 2, borderColor: "#fff",
    shadowColor: "#000", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.4, shadowRadius: 2, elevation: 3,
  },
  controlRow:  { flexDirection: "row", alignItems: "center", gap: 10 },
  playBtn:     { width: 36, height: 36, borderRadius: 18, backgroundColor: DEFAULT_CLUB_COLOR, alignItems: "center", justifyContent: "center" },
  playBtnText: { color: "#fff", fontSize: 14 },
  timeText:    { color: "rgba(255,255,255,0.8)", fontSize: 12 },
  clipName:    { color: "#9ca3af", fontSize: 10, flex: 1, textAlign: "right" },

  // Player selector
  playerSelector:      { backgroundColor: "#111", paddingVertical: 10, paddingHorizontal: 12 },
  selectorTitle:       { color: "#6b7280", fontSize: 10, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 8 },
  playerChip:          { alignItems: "center", marginRight: 14, width: 56 },
  playerChipActive:    {},
  playerDot:           { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  playerDotText:       { color: "#fff", fontSize: 15, fontWeight: "800" },
  playerChipName:      { color: "#9ca3af", fontSize: 10, textAlign: "center" },
  playerChipNameActive:{ color: "#f9fafb", fontWeight: "700" },
  playerChipGoals:     { color: "#fbbf24", fontSize: 10, marginTop: 1 },

  // Clip selector
  clipSelector:       { backgroundColor: "#0d0d0d", paddingVertical: 8, paddingHorizontal: 12 },
  clipChip:           { marginRight: 8, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: "#1f2937", borderWidth: 1, borderColor: "#374151" },
  clipChipActive:     { borderColor: DEFAULT_CLUB_COLOR, backgroundColor: "rgba(220,10,45,0.12)" },
  clipChipText:       { color: "#9ca3af", fontSize: 10 },
  clipChipTextActive: { color: DEFAULT_CLUB_COLOR, fontWeight: "700" },
});

// Stats bottom-sheet styles
const bs = StyleSheet.create({
  container: { padding: 20 },
  header:    { flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderLeftWidth: 4, paddingLeft: 10, marginBottom: 16 },
  title:     { color: "#f9fafb", fontSize: 18, fontWeight: "800" },
  closeBtn:  { padding: 6 },
  closeBtnText: { color: "#9ca3af", fontSize: 16 },
  statRow:   { flexDirection: "row", gap: 10, marginBottom: 16 },
  statBox:   { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 10, alignItems: "center", backgroundColor: "#1f2937" },
  statVal:   { fontSize: 20, fontWeight: "800" },
  statLbl:   { color: "#9ca3af", fontSize: 10, marginTop: 2, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.5 },
  sectionLbl:{ color: "#6b7280", fontSize: 11, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 8 },
  list:      { maxHeight: 200 },
  playerRow: { flexDirection: "row", alignItems: "center", paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: "#1f2937", gap: 8 },
  playerName:{ color: "#f3f4f6", fontSize: 13, fontWeight: "600", flex: 1 },
  playerStat:{ color: "#9ca3af", fontSize: 11, minWidth: 60, textAlign: "right" },
});

// Pitch marking styles
const pm = StyleSheet.create({
  line:   { position: "absolute", backgroundColor: "rgba(255,255,255,0.35)" },
  circle: { position: "absolute", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.35)", backgroundColor: "transparent" },
  spot:   { position: "absolute", width: 6, height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.5)" },
  box:    { position: "absolute", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.35)", backgroundColor: "transparent" },
});
