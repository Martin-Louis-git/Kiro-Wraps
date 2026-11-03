/**
 * FootballPitch.tsx
 * -----------------
 * Football pitch with per-player goal-clip video playback.
 *
 * Attack-line players who have a matching S3 goal clip are tappable directly
 * on the pitch. Selecting one opens a full-screen 9:16 video modal that
 * auto-plays the clip with a Bayern-red (#dc0a2d) progress bar.
 *
 * Zone overlays (all four lines) still show aggregate Goals / Passes on tap.
 *
 * Dependencies:
 *   expo-av  (Video, AVPlaybackStatus)  — install with:
 *   npx expo install expo-av
 */

import React, { useCallback, useRef, useState } from "react";
import {
  Animated,
  Dimensions,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Video, AVPlaybackStatus, ResizeMode } from "expo-av";

import seasonData from "./bayern_season_summary.json";

// ─── Constants ────────────────────────────────────────────────────────────────

const BAYERN_RED   = "#dc0a2d";
const SCREEN       = Dimensions.get("window");
const PITCH_WIDTH  = SCREEN.width - 32;
const PITCH_HEIGHT = PITCH_WIDTH * 1.55;

// S3 bucket + prefix for goal clips (pre-signed or public URL base)
// Replace S3_BASE_URL with your CloudFront distribution or pre-signed URL
// generator. The filenames below match exactly what is in the bucket.
const S3_BASE_URL =
  "https://hackathon-data-639901417421.s3.eu-central-1.amazonaws.com/" +
  "Challenge%201%20%E2%80%93%20Build%20Bundesliga%20Wrapped/data/" +
  "260210%20Hackathon%202026%20Recherche/Goal%20Clips/";

// ─── Types ────────────────────────────────────────────────────────────────────

type TacticalLine = "Goalkeeper" | "Defense" | "Midfield" | "Attack";

interface PlayerStat {
  player_id: string;
  name: string;
  line: TacticalLine;
  playing_time: string;
  passes: number;
  goals: number;
  xG: number;
  saves: number;
  goalkeeper: boolean;
}

interface LineStat {
  Passes: number;
  Goals: number;
  xG: number;
  Saves: number;
}

interface GoalClip {
  /** Exact S3 filename (URL-encoded spaces handled at runtime) */
  filename: string;
  label: string;
}

// ─── Goal-clip catalogue ──────────────────────────────────────────────────────
// Keyed by player_id from bayern_season_summary.json.
// Multiple clips per player → first one auto-plays, rest shown as thumbnails.

const GOAL_CLIPS: Record<string, GoalClip[]> = {
  // Harry Kane  (DFL-OBJ-J00ZZ3)
  "DFL-OBJ-J00ZZ3": [
    {
      filename: "2425_MDC_MD19_KaneGoalSMMF_916_ENG_01.mp4",
      label: "Kane Goal MD19",
    },
    {
      filename: "9x16_Kane Hat-Trick MDC_VJ_DIR_FÜR_241021_4246883.mp4",
      label: "Kane Hat-Trick",
    },
    {
      filename: "9x16_MDC_Kane_ClassicalMusic_VJ_DIR_FIS_251124_4311638.mp4",
      label: "Kane – Classical",
    },
    {
      filename: "9x16_MDC_Kane_VJ_DIR_FIS_251124_4311639.mp4",
      label: "Kane Goal",
    },
  ],
  // Jamal Musiala  (DFL-OBJ-002GCR)
  "DFL-OBJ-002GCR": [
    {
      filename: "9x16_GoalMusiala_VJ_DIR_HED_250224_MDF_4486194.mp4",
      label: "Musiala Goal Feb",
    },
    {
      filename: "9x16_JamalMusialaGoalSMMF_VJ_DIR_GOL_241223_MDF_4373229.mp4",
      label: "Musiala Goal Dec",
    },
    {
      filename: "9x16_MD10-MusialaGoal_VJ_DIR_FIS_241111_4291283.mp4",
      label: "Musiala MD10",
    },
  ],
  // Alphonso Davies  (DFL-OBJ-002FWZ) — in Defense line but has a goal clip
  "DFL-OBJ-002FWZ": [
    {
      filename: "9x16_DaviesGoalMD15_VJ_DIR_GOL_241223_03_MDF_4372981.mp4",
      label: "Davies Goal MD15",
    },
  ],
  // Thomas Müller  (DFL-OBJ-0000IA)
  "DFL-OBJ-0000IA": [
    {
      filename: "9x16_ThomasMullerGoalMD2_VJ_DIR_GOL_020924_4165454.mp4",
      label: "Müller Goal MD2",
    },
  ],
};

/** Build a fully-encoded S3 URL from a raw filename */
function clipUrl(filename: string): string {
  return S3_BASE_URL + encodeURIComponent(filename);
}

/** Return true if this player has at least one goal clip */
function hasClip(playerId: string): boolean {
  return playerId in GOAL_CLIPS;
}

// ─── Pitch layout helpers ─────────────────────────────────────────────────────

const LINE_FALLBACK_COORDS: Record<TacticalLine, { x: number; y: number }[]> = {
  Goalkeeper: [{ x: 0.50, y: 0.92 }],
  Defense: [
    { x: 0.20, y: 0.76 }, { x: 0.38, y: 0.76 },
    { x: 0.62, y: 0.76 }, { x: 0.80, y: 0.76 },
  ],
  Midfield: [
    { x: 0.25, y: 0.55 }, { x: 0.42, y: 0.55 },
    { x: 0.58, y: 0.55 }, { x: 0.75, y: 0.55 },
  ],
  Attack: [
    { x: 0.25, y: 0.22 }, { x: 0.50, y: 0.18 },
    { x: 0.75, y: 0.22 },
  ],
};

const ZONE_BANDS: Record<TacticalLine, { top: number; bottom: number }> = {
  Attack:     { top: 0.00, bottom: 0.35 },
  Midfield:   { top: 0.35, bottom: 0.65 },
  Defense:    { top: 0.65, bottom: 0.88 },
  Goalkeeper: { top: 0.88, bottom: 1.00 },
};

const ZONE_COLORS: Record<TacticalLine, string> = {
  Attack:     "rgba(220,38,38,0.18)",
  Midfield:   "rgba(234,179,8,0.18)",
  Defense:    "rgba(59,130,246,0.18)",
  Goalkeeper: "rgba(34,197,94,0.18)",
};

const ZONE_BORDER: Record<TacticalLine, string> = {
  Attack:     BAYERN_RED,
  Midfield:   "#ca8a04",
  Defense:    "#2563eb",
  Goalkeeper: "#16a34a",
};

function topPlayersByLine(
  players: PlayerStat[],
  line: TacticalLine,
  n: number
): PlayerStat[] {
  return players
    .filter((p) => p.line === line && p.passes > 0)
    .sort((a, b) => b.passes - a.passes)
    .slice(0, n);
}

// ─── VideoPlayerModal ─────────────────────────────────────────────────────────

interface VideoPlayerModalProps {
  player: PlayerStat;
  onClose: () => void;
}

const VideoPlayerModal: React.FC<VideoPlayerModalProps> = ({ player, onClose }) => {
  const clips = GOAL_CLIPS[player.player_id] ?? [];
  const [activeIdx, setActiveIdx] = useState(0);
  const [progress, setProgress] = useState(0);       // 0–1
  const [duration, setDuration] = useState(0);       // ms
  const [isPlaying, setIsPlaying] = useState(true);
  const [isBuffering, setIsBuffering] = useState(true);
  const videoRef = useRef<Video>(null);
  const progressAnim = useRef(new Animated.Value(0)).current;

  const activeClip = clips[activeIdx];

  const handlePlaybackStatus = useCallback(
    (status: AVPlaybackStatus) => {
      if (!status.isLoaded) {
        setIsBuffering(true);
        return;
      }
      setIsBuffering(status.isBuffering);
      setIsPlaying(status.isPlaying);

      const dur = status.durationMillis ?? 0;
      const pos = status.positionMillis ?? 0;
      setDuration(dur);

      const pct = dur > 0 ? pos / dur : 0;
      setProgress(pct);
      Animated.timing(progressAnim, {
        toValue: pct,
        duration: 250,
        useNativeDriver: false,
      }).start();

      // Loop back to start when finished
      if (status.didJustFinish) {
        videoRef.current?.replayAsync();
      }
    },
    [progressAnim]
  );

  const togglePlay = async () => {
    if (!videoRef.current) return;
    if (isPlaying) {
      await videoRef.current.pauseAsync();
    } else {
      await videoRef.current.playAsync();
    }
  };

  const switchClip = (idx: number) => {
    setActiveIdx(idx);
    setProgress(0);
    progressAnim.setValue(0);
    setIsBuffering(true);
  };

  const formatTime = (ms: number) => {
    const s = Math.floor(ms / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ["0%", "100%"],
  });

  return (
    <Modal
      visible
      transparent={false}
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={vs.screen}>
        {/* ── Video (9:16) ── */}
        <View style={vs.videoWrapper}>
          <Video
            ref={videoRef}
            source={{ uri: clipUrl(activeClip.filename) }}
            style={vs.video}
            resizeMode={ResizeMode.COVER}
            shouldPlay
            isLooping={false}
            onPlaybackStatusUpdate={handlePlaybackStatus}
            accessibilityLabel={`Goal clip: ${activeClip.label}`}
          />

          {/* Buffering spinner overlay */}
          {isBuffering && (
            <View style={vs.bufferOverlay}>
              <Text style={vs.bufferText}>⏳</Text>
            </View>
          )}

          {/* Top bar */}
          <View style={vs.topBar}>
            <Pressable onPress={onClose} style={vs.backBtn} accessibilityLabel="Close video">
              <Text style={vs.backBtnText}>✕</Text>
            </Pressable>
            <View style={vs.playerBadge}>
              <Text style={vs.playerBadgeName}>{player.name}</Text>
              <Text style={vs.playerBadgeGoals}>⚽ {player.goals} goals this season</Text>
            </View>
          </View>

          {/* Bottom controls */}
          <View style={vs.controls}>
            {/* Progress bar */}
            <View style={vs.progressTrack}>
              <Animated.View
                style={[vs.progressFill, { width: progressWidth }]}
              />
              <View style={vs.progressThumbWrapper}>
                <Animated.View
                  style={[
                    vs.progressThumb,
                    {
                      left: progressAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0, SCREEN.width - 32 - 12],
                      }),
                    },
                  ]}
                />
              </View>
            </View>

            {/* Time + play/pause */}
            <View style={vs.controlRow}>
              <TouchableOpacity
                onPress={togglePlay}
                style={vs.playBtn}
                accessibilityLabel={isPlaying ? "Pause" : "Play"}
                accessibilityRole="button"
              >
                <Text style={vs.playBtnText}>{isPlaying ? "⏸" : "▶"}</Text>
              </TouchableOpacity>
              <Text style={vs.timeText}>
                {formatTime(progress * duration)} / {formatTime(duration)}
              </Text>
              <Text style={vs.clipLabel} numberOfLines={1}>
                {activeClip.label}
              </Text>
            </View>
          </View>
        </View>

        {/* ── Clip selector (if player has multiple clips) ── */}
        {clips.length > 1 && (
          <View style={vs.clipSelector}>
            <Text style={vs.clipSelectorTitle}>More clips</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {clips.map((clip, idx) => (
                <TouchableOpacity
                  key={clip.filename}
                  onPress={() => switchClip(idx)}
                  style={[
                    vs.clipThumb,
                    idx === activeIdx && vs.clipThumbActive,
                  ]}
                  accessibilityLabel={`Play clip: ${clip.label}`}
                  accessibilityRole="button"
                >
                  <Text style={vs.clipThumbIcon}>🎬</Text>
                  <Text
                    style={[
                      vs.clipThumbLabel,
                      idx === activeIdx && vs.clipThumbLabelActive,
                    ]}
                    numberOfLines={2}
                  >
                    {clip.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        )}

        {/* ── Player stats strip ── */}
        <View style={vs.statsStrip}>
          {[
            { label: "Goals", value: player.goals },
            { label: "xG",    value: player.xG.toFixed(1) },
            { label: "Passes",value: player.passes.toLocaleString() },
            { label: "Time",  value: player.playing_time.slice(0, 5) + "h" },
          ].map((s) => (
            <View key={s.label} style={vs.statItem}>
              <Text style={vs.statItemValue}>{s.value}</Text>
              <Text style={vs.statItemLabel}>{s.label}</Text>
            </View>
          ))}
        </View>
      </View>
    </Modal>
  );
};

// ─── PlayerIcon ───────────────────────────────────────────────────────────────

interface PlayerIconProps {
  player: PlayerStat;
  x: number;
  y: number;
  onPress?: (player: PlayerStat) => void;
}

const PlayerIcon: React.FC<PlayerIconProps> = ({ player, x, y, onPress }) => {
  const cx = x * PITCH_WIDTH;
  const cy = y * PITCH_HEIGHT;
  const shortName = player.name.split(" ").pop() ?? player.name;
  const clipAvailable = hasClip(player.player_id);

  return (
    <TouchableOpacity
      disabled={!clipAvailable}
      onPress={() => onPress?.(player)}
      style={[
        styles.playerIcon,
        {
          left: cx - 18,
          top:  cy - 18,
          backgroundColor: player.goalkeeper ? "#16a34a" : BAYERN_RED,
          borderColor: clipAvailable ? "#fbbf24" : "#fff",
          borderWidth: clipAvailable ? 2.5 : 2,
        },
      ]}
      accessibilityLabel={
        clipAvailable
          ? `${player.name}, ${player.goals} goals. Tap to watch goal clip.`
          : `${player.name}, ${player.goals} goals`
      }
      accessibilityRole={clipAvailable ? "button" : "text"}
    >
      <Text style={styles.playerInitial}>
        {shortName.charAt(0).toUpperCase()}
      </Text>

      {/* Goal count badge */}
      {player.goals > 0 && (
        <View style={styles.goalBadge}>
          <Text style={styles.goalBadgeText}>{player.goals}</Text>
        </View>
      )}

      {/* Video indicator for players with clips */}
      {clipAvailable && (
        <View style={styles.videoBadge}>
          <Text style={styles.videoBadgeText}>▶</Text>
        </View>
      )}

      <Text style={styles.playerLabel} numberOfLines={1}>
        {shortName.length > 7 ? shortName.slice(0, 6) + "." : shortName}
      </Text>
    </TouchableOpacity>
  );
};

// ─── StatsCard (zone modal) ───────────────────────────────────────────────────

interface StatsCardProps {
  line: TacticalLine;
  stats: LineStat;
  players: PlayerStat[];
  onClose: () => void;
  onPlayerPress: (player: PlayerStat) => void;
}

const StatsCard: React.FC<StatsCardProps> = ({
  line, stats, players, onClose, onPlayerPress,
}) => {
  const linePlayers = players
    .filter((p) => p.line === line && p.passes > 0)
    .sort((a, b) => b.goals - a.goals);
  const accent = ZONE_BORDER[line];

  return (
    <View style={styles.cardContainer}>
      <View style={[styles.cardHeader, { borderLeftColor: accent }]}>
        <Text style={styles.cardTitle}>{line} Line</Text>
        <Pressable onPress={onClose} style={styles.closeBtn} accessibilityLabel="Close">
          <Text style={styles.closeBtnText}>✕</Text>
        </Pressable>
      </View>

      {/* Headline stats */}
      <View style={styles.statRow}>
        <StatBox label="Goals"  value={stats.Goals}                  color={accent} />
        <StatBox label="Passes" value={stats.Passes.toLocaleString()} color={accent} />
        <StatBox label="xG"     value={stats.xG.toFixed(1)}           color={accent} />
        {line === "Goalkeeper" && (
          <StatBox label="Saves" value={stats.Saves} color={accent} />
        )}
      </View>

      <Text style={styles.sectionLabel}>
        Players {line === "Attack" ? "· tap ▶ to watch goal clip" : ""}
      </Text>

      <ScrollView style={styles.playerList} showsVerticalScrollIndicator={false}>
        {linePlayers.slice(0, 8).map((p) => {
          const canWatch = hasClip(p.player_id);
          return (
            <TouchableOpacity
              key={p.player_id}
              disabled={!canWatch}
              onPress={() => onPlayerPress(p)}
              style={[
                styles.playerRow,
                canWatch && styles.playerRowClickable,
              ]}
              accessibilityLabel={
                canWatch
                  ? `${p.name}, ${p.goals} goals. Tap to watch clip.`
                  : `${p.name}, ${p.goals} goals`
              }
              accessibilityRole={canWatch ? "button" : "text"}
            >
              <Text style={styles.playerRowName} numberOfLines={1}>
                {canWatch ? "▶ " : ""}{p.name}
              </Text>
              <Text style={styles.playerRowStat}>{p.goals}⚽</Text>
              <Text style={styles.playerRowStat}>{p.passes.toLocaleString()} pass</Text>
              <Text style={styles.playerRowStat}>{p.xG.toFixed(1)} xG</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
};

const StatBox: React.FC<{ label: string; value: number | string; color: string }> = ({
  label, value, color,
}) => (
  <View style={[styles.statBox, { borderColor: color }]}>
    <Text style={[styles.statValue, { color }]}>{value}</Text>
    <Text style={styles.statLabel}>{label}</Text>
  </View>
);

// ─── PitchMarkings ────────────────────────────────────────────────────────────

const PitchMarkings: React.FC<{ width: number; height: number }> = ({ width, height }) => {
  const hw       = width / 2;
  const penaltyW = width * 0.52;
  const penaltyH = height * 0.16;
  const goalW    = width * 0.24;
  const goalH    = height * 0.05;
  const circleR  = width * 0.14;

  return (
    <>
      <View style={[styles.marking, { top: height / 2 - 1, left: 0, width, height: 2 }]} />
      <View style={[styles.markingCircle, {
        width: circleR * 2, height: circleR * 2, borderRadius: circleR,
        top: height / 2 - circleR, left: hw - circleR,
      }]} />
      <View style={[styles.markingSpot, { top: height / 2 - 3, left: hw - 3 }]} />
      <View style={[styles.markingBox, { top: 0, left: hw - penaltyW / 2, width: penaltyW, height: penaltyH }]} />
      <View style={[styles.markingBox, { top: 0, left: hw - goalW / 2, width: goalW, height: goalH }]} />
      <View style={[styles.markingBox, { bottom: 0, left: hw - penaltyW / 2, width: penaltyW, height: penaltyH }]} />
      <View style={[styles.markingBox, { bottom: 0, left: hw - goalW / 2, width: goalW, height: goalH }]} />
    </>
  );
};

// ─── FootballPitch (main export) ──────────────────────────────────────────────

const FootballPitch: React.FC = () => {
  const players    = seasonData.players as PlayerStat[];
  const byLine     = seasonData.by_line as Record<TacticalLine, LineStat>;
  const teamTotals = seasonData.team_totals;

  // Zone stats modal
  const [selectedLine, setSelectedLine] = useState<TacticalLine | null>(null);
  // Video modal
  const [videoPlayer, setVideoPlayer] = useState<PlayerStat | null>(null);

  const displayPlayers: Record<TacticalLine, PlayerStat[]> = {
    Goalkeeper: topPlayersByLine(players, "Goalkeeper", 1),
    Defense:    topPlayersByLine(players, "Defense",    4),
    Midfield:   topPlayersByLine(players, "Midfield",   4),
    Attack:     topPlayersByLine(players, "Attack",     3),
  };

  const handlePlayerPress = (player: PlayerStat) => {
    if (hasClip(player.player_id)) {
      setSelectedLine(null);   // close zone modal if open
      setVideoPlayer(player);
    }
  };

  return (
    <View style={styles.screen}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>FC Bayern München</Text>
        <Text style={styles.headerSub}>
          2024/25 · {teamTotals.matches_played} matches · {teamTotals.total_goals} goals
        </Text>
        <Text style={styles.headerHint}>Tap ▶ players to watch goal clips</Text>
      </View>

      {/* Pitch */}
      <View style={[styles.pitch, { width: PITCH_WIDTH, height: PITCH_HEIGHT }]}>
        <PitchMarkings width={PITCH_WIDTH} height={PITCH_HEIGHT} />

        {/* Player icons */}
        {(Object.keys(displayPlayers) as TacticalLine[]).map((line) =>
          displayPlayers[line].map((player, idx) => {
            const fallbacks = LINE_FALLBACK_COORDS[line];
            const coords    = fallbacks[idx % fallbacks.length];
            return (
              <PlayerIcon
                key={player.player_id}
                player={player}
                x={coords.x}
                y={coords.y}
                onPress={handlePlayerPress}
              />
            );
          })
        )}

        {/* Zone overlays */}
        {(Object.keys(ZONE_BANDS) as TacticalLine[]).map((line) => {
          const band   = ZONE_BANDS[line];
          const top    = band.top * PITCH_HEIGHT;
          const height = (band.bottom - band.top) * PITCH_HEIGHT;
          const stats  = byLine[line];
          return (
            <TouchableOpacity
              key={line}
              activeOpacity={0.7}
              onPress={() => setSelectedLine(line)}
              style={[
                styles.zoneOverlay,
                { top, height, backgroundColor: ZONE_COLORS[line], borderColor: ZONE_BORDER[line] },
              ]}
              accessibilityLabel={`${line} zone. ${stats.Goals} goals, ${stats.Passes} passes.`}
              accessibilityRole="button"
            >
              <View style={[styles.zonePill, { backgroundColor: ZONE_BORDER[line] }]}>
                <Text style={styles.zonePillText}>{line.toUpperCase()}</Text>
              </View>
              <View style={styles.zoneQuickStats}>
                <Text style={[styles.zoneStatText, { color: ZONE_BORDER[line] }]}>⚽ {stats.Goals}</Text>
                <Text style={[styles.zoneStatText, { color: ZONE_BORDER[line] }]}>🎯 {stats.Passes.toLocaleString()}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Legend */}
      <View style={styles.legend}>
        {(Object.keys(ZONE_BORDER) as TacticalLine[]).map((line) => (
          <View key={line} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: ZONE_BORDER[line] }]} />
            <Text style={styles.legendText}>{line}</Text>
          </View>
        ))}
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: "#fbbf24" }]} />
          <Text style={styles.legendText}>Has clip ▶</Text>
        </View>
      </View>

      {/* Zone stats bottom-sheet modal */}
      <Modal
        visible={selectedLine !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedLine(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setSelectedLine(null)}>
          <Pressable style={styles.modalSheet} onPress={() => {}}>
            {selectedLine && (
              <StatsCard
                line={selectedLine}
                stats={byLine[selectedLine]}
                players={players}
                onClose={() => setSelectedLine(null)}
                onPlayerPress={handlePlayerPress}
              />
            )}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Full-screen video modal */}
      {videoPlayer && (
        <VideoPlayerModal
          player={videoPlayer}
          onClose={() => setVideoPlayer(null)}
        />
      )}
    </View>
  );
};

export default FootballPitch;

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#0a0a0a",
    alignItems: "center",
    paddingTop: 16,
    paddingBottom: 24,
  },
  header: { alignItems: "center", marginBottom: 12 },
  headerTitle: { color: BAYERN_RED, fontSize: 20, fontWeight: "800", letterSpacing: 0.5 },
  headerSub:   { color: "#9ca3af", fontSize: 12, marginTop: 2 },
  headerHint:  { color: "#fbbf24", fontSize: 11, marginTop: 4, fontStyle: "italic" },

  pitch: {
    borderRadius: 8,
    backgroundColor: "#166534",
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.25)",
    overflow: "hidden",
    position: "relative",
  },

  marking:       { position: "absolute", backgroundColor: "rgba(255,255,255,0.35)" },
  markingCircle: { position: "absolute", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.35)", backgroundColor: "transparent" },
  markingSpot:   { position: "absolute", width: 6, height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.5)" },
  markingBox:    { position: "absolute", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.35)", backgroundColor: "transparent" },

  zoneOverlay: {
    position: "absolute", left: 0, right: 0,
    borderTopWidth: 1, borderBottomWidth: 1, borderStyle: "dashed",
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 10,
  },
  zonePill:       { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 },
  zonePillText:   { color: "#fff", fontSize: 9, fontWeight: "700", letterSpacing: 1 },
  zoneQuickStats: { flexDirection: "row", gap: 8 },
  zoneStatText:   { fontSize: 11, fontWeight: "700" },

  playerIcon: {
    position: "absolute", width: 36, height: 36, borderRadius: 18,
    alignItems: "center", justifyContent: "center",
    shadowColor: "#000", shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.5, shadowRadius: 3, elevation: 4,
  },
  playerInitial: { color: "#fff", fontSize: 13, fontWeight: "800" },
  goalBadge: {
    position: "absolute", top: -4, right: -4,
    backgroundColor: "#fbbf24", borderRadius: 8,
    minWidth: 16, height: 16,
    alignItems: "center", justifyContent: "center",
    paddingHorizontal: 2, borderWidth: 1, borderColor: "#fff",
  },
  goalBadgeText: { color: "#000", fontSize: 9, fontWeight: "800" },
  videoBadge: {
    position: "absolute", bottom: -4, right: -4,
    backgroundColor: "#fff", borderRadius: 8,
    width: 14, height: 14,
    alignItems: "center", justifyContent: "center",
  },
  videoBadgeText: { color: BAYERN_RED, fontSize: 7, fontWeight: "900" },
  playerLabel: {
    position: "absolute", bottom: -16, color: "#fff",
    fontSize: 9, fontWeight: "600",
    textShadowColor: "#000", textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2,
    width: 50, textAlign: "center", left: -7,
  },

  legend: { flexDirection: "row", marginTop: 20, gap: 12, flexWrap: "wrap", justifyContent: "center" },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  legendDot:  { width: 10, height: 10, borderRadius: 5 },
  legendText: { color: "#d1d5db", fontSize: 11 },

  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "flex-end" },
  modalSheet: {
    backgroundColor: "#111827",
    borderTopLeftRadius: 20, borderTopRightRadius: 20,
    paddingBottom: 32, maxHeight: "70%",
  },

  cardContainer: { padding: 20 },
  cardHeader: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    borderLeftWidth: 4, paddingLeft: 10, marginBottom: 16,
  },
  cardTitle:    { color: "#f9fafb", fontSize: 18, fontWeight: "800" },
  closeBtn:     { padding: 6 },
  closeBtnText: { color: "#9ca3af", fontSize: 16 },

  statRow: { flexDirection: "row", gap: 10, marginBottom: 16 },
  statBox: {
    flex: 1, borderWidth: 1, borderRadius: 10,
    paddingVertical: 10, alignItems: "center", backgroundColor: "#1f2937",
  },
  statValue: { fontSize: 20, fontWeight: "800" },
  statLabel: {
    color: "#9ca3af", fontSize: 10, marginTop: 2,
    fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.5,
  },

  sectionLabel: {
    color: "#6b7280", fontSize: 11, fontWeight: "700",
    textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 8,
  },
  playerList: { maxHeight: 200 },
  playerRow: {
    flexDirection: "row", alignItems: "center",
    paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: "#1f2937", gap: 8,
  },
  playerRowClickable: { backgroundColor: "rgba(220,10,45,0.08)", borderRadius: 6, paddingHorizontal: 4 },
  playerRowName: { color: "#f3f4f6", fontSize: 13, fontWeight: "600", flex: 1 },
  playerRowStat: { color: "#9ca3af", fontSize: 11, minWidth: 60, textAlign: "right" },
});

// ─── Video player styles ──────────────────────────────────────────────────────

const vs = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#000" },

  // 9:16 video container — fills screen width, height = width * 16/9
  videoWrapper: {
    width: SCREEN.width,
    height: SCREEN.width * (16 / 9),
    backgroundColor: "#000",
    position: "relative",
  },
  video: { width: "100%", height: "100%" },

  bufferOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center", justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  bufferText: { fontSize: 36 },

  topBar: {
    position: "absolute", top: 0, left: 0, right: 0,
    flexDirection: "row", alignItems: "flex-start",
    paddingTop: 48, paddingHorizontal: 16,
    paddingBottom: 12,
    background: "transparent",
  },
  backBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center", justifyContent: "center",
    marginRight: 12,
  },
  backBtnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  playerBadge: {
    backgroundColor: "rgba(0,0,0,0.55)",
    borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6,
    borderLeftWidth: 3, borderLeftColor: BAYERN_RED,
  },
  playerBadgeName:  { color: "#fff", fontSize: 15, fontWeight: "800" },
  playerBadgeGoals: { color: "#fbbf24", fontSize: 11, marginTop: 1 },

  controls: {
    position: "absolute", bottom: 0, left: 0, right: 0,
    paddingHorizontal: 16, paddingBottom: 16,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  progressTrack: {
    height: 4, backgroundColor: "rgba(255,255,255,0.25)",
    borderRadius: 2, marginBottom: 10, overflow: "visible",
  },
  progressFill: {
    height: "100%", backgroundColor: BAYERN_RED,
    borderRadius: 2,
  },
  progressThumbWrapper: { position: "absolute", top: -4, left: 0, right: 0 },
  progressThumb: {
    position: "absolute", width: 12, height: 12, borderRadius: 6,
    backgroundColor: BAYERN_RED,
    borderWidth: 2, borderColor: "#fff",
    shadowColor: "#000", shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.4, shadowRadius: 2, elevation: 3,
  },
  controlRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  playBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: BAYERN_RED,
    alignItems: "center", justifyContent: "center",
  },
  playBtnText: { color: "#fff", fontSize: 14 },
  timeText:    { color: "rgba(255,255,255,0.8)", fontSize: 12, fontVariant: ["tabular-nums"] },
  clipLabel:   { color: "#fff", fontSize: 12, fontWeight: "600", flex: 1, textAlign: "right" },

  clipSelector: {
    backgroundColor: "#111", paddingVertical: 12, paddingHorizontal: 16,
  },
  clipSelectorTitle: {
    color: "#9ca3af", fontSize: 11, fontWeight: "700",
    textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 8,
  },
  clipThumb: {
    width: 90, marginRight: 10, alignItems: "center",
    backgroundColor: "#1f2937", borderRadius: 8,
    padding: 8, borderWidth: 1, borderColor: "#374151",
  },
  clipThumbActive: { borderColor: BAYERN_RED, backgroundColor: "rgba(220,10,45,0.12)" },
  clipThumbIcon:   { fontSize: 22, marginBottom: 4 },
  clipThumbLabel:  { color: "#9ca3af", fontSize: 10, textAlign: "center" },
  clipThumbLabelActive: { color: BAYERN_RED, fontWeight: "700" },

  statsStrip: {
    flexDirection: "row", backgroundColor: "#111",
    paddingVertical: 14, paddingHorizontal: 16,
    borderTopWidth: 1, borderTopColor: "#1f2937",
  },
  statItem:      { flex: 1, alignItems: "center" },
  statItemValue: { color: "#f9fafb", fontSize: 18, fontWeight: "800" },
  statItemLabel: {
    color: "#6b7280", fontSize: 10, marginTop: 2,
    textTransform: "uppercase", letterSpacing: 0.5,
  },
});
