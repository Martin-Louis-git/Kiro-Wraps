import { StatusBar, StyleSheet, View } from 'react-native';
import { useState } from 'react';
import FootballPitch from './FootballPitch';
import FanIdentity from './FanIdentity';
import UserPicker, { type SlimUser } from './UserPicker';
import { Text, TouchableOpacity } from 'react-native';

// ─── Screen types ─────────────────────────────────────────────────────────────

type Tab = 'pitch' | 'identity';

export default function App() {
  const [tab,          setTab]          = useState<Tab>('pitch');
  const [selectedUser, setSelectedUser] = useState<SlimUser | null>(null);
  // 'picker' | 'card' — sub-state within the identity tab
  const [identityView, setIdentityView] = useState<'picker' | 'card'>('picker');

  const handleSelectUser = (user: SlimUser) => {
    setSelectedUser(user);
    setIdentityView('card');
  };

  const handleBack = () => {
    setIdentityView('picker');
  };

  return (
    <>
      <StatusBar barStyle="light-content" backgroundColor="#0a0a0a" />

      {/* Tab bar */}
      <View style={styles.tabs}>
        {(['pitch', 'identity'] as Tab[]).map(t => (
          <TouchableOpacity
            key={t}
            onPress={() => setTab(t)}
            style={[styles.tab, tab === t && styles.tabActive]}
            accessibilityRole="tab"
            accessibilityLabel={t === 'pitch' ? 'Football Pitch' : 'Fan Identity'}
          >
            <Text style={[styles.tabText, tab === t && styles.tabTextActive]}>
              {t === 'pitch' ? '⚽  Pitch' : '🏆  Fan Identity'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Screens */}
      {tab === 'pitch' ? (
        <FootballPitch />
      ) : identityView === 'picker' ? (
        <UserPicker onSelect={handleSelectUser} />
      ) : (
        <FanIdentity user={selectedUser} onBack={handleBack} />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#111827',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(220,10,45,0.2)',
    paddingTop: 48,
  },
  tab: {
    flex: 1, paddingVertical: 12, alignItems: 'center',
    borderBottomWidth: 2, borderBottomColor: 'transparent',
  },
  tabActive:     { borderBottomColor: '#dc0a2d' },
  tabText:       { color: '#6b7280', fontSize: 13, fontWeight: '600' },
  tabTextActive: { color: '#f9fafb', fontWeight: '800' },
});
