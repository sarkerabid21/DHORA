import React from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Image,
} from 'react-native';
import { X, Download, Share, PlusSquare, Smartphone } from 'lucide-react-native';
import { useThemeStore } from '../../stores/themeStore';
import { SPACING, RADIUS } from '../../constants/theme';
import { Button } from './Button';

export interface PwaInstallModalProps {
  visible: boolean;
  isIos: boolean;
  onClose: () => void;
}

export const PwaInstallModal: React.FC<PwaInstallModalProps> = ({
  visible,
  isIos,
  onClose,
}) => {
  const { theme } = useThemeStore();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <TouchableOpacity
            onPress={onClose}
            style={[styles.closeBtn, { backgroundColor: theme.surfaceVariant }]}
            accessibilityLabel="Close install guide"
          >
            <X size={18} color={theme.textPrimary} />
          </TouchableOpacity>

          <View style={styles.brandHeader}>
            <Image
              source={require('../../../assets/dhora-logo.jpg')}
              style={styles.logo}
              resizeMode="cover"
            />
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: theme.textPrimary }]}>
                Install DHORA App
              </Text>
              <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
                Fast full-screen wardrobe &amp; offline access on your device
              </Text>
            </View>
          </View>

          <View style={[styles.stepsBox, { backgroundColor: theme.surfaceVariant, borderColor: theme.border }]}>
            {isIos ? (
              <>
                <View style={styles.stepRow}>
                  <View style={[styles.stepIcon, { backgroundColor: theme.accentLight }]}>
                    <Share size={16} color={theme.accent} />
                  </View>
                  <Text style={[styles.stepText, { color: theme.textPrimary }]}>
                    1. Tap the <Text style={styles.bold}>Share</Text> button at the bottom of Safari.
                  </Text>
                </View>

                <View style={styles.stepRow}>
                  <View style={[styles.stepIcon, { backgroundColor: theme.accentLight }]}>
                    <PlusSquare size={16} color={theme.accent} />
                  </View>
                  <Text style={[styles.stepText, { color: theme.textPrimary }]}>
                    2. Scroll down and tap <Text style={styles.bold}>"Add to Home Screen"</Text>.
                  </Text>
                </View>

                <View style={styles.stepRow}>
                  <View style={[styles.stepIcon, { backgroundColor: theme.accentLight }]}>
                    <Smartphone size={16} color={theme.accent} />
                  </View>
                  <Text style={[styles.stepText, { color: theme.textPrimary }]}>
                    3. Tap <Text style={styles.bold}>Add</Text> — DHORA will appear on your home screen like a native app!
                  </Text>
                </View>
              </>
            ) : (
              <>
                <View style={styles.stepRow}>
                  <View style={[styles.stepIcon, { backgroundColor: theme.accentLight }]}>
                    <Download size={16} color={theme.accent} />
                  </View>
                  <Text style={[styles.stepText, { color: theme.textPrimary }]}>
                    1. Click the <Text style={styles.bold}>Install (⊕)</Text> icon in your browser address bar, or open menu (<Text style={styles.bold}>⋮</Text>).
                  </Text>
                </View>

                <View style={styles.stepRow}>
                  <View style={[styles.stepIcon, { backgroundColor: theme.accentLight }]}>
                    <Smartphone size={16} color={theme.accent} />
                  </View>
                  <Text style={[styles.stepText, { color: theme.textPrimary }]}>
                    2. Select <Text style={styles.bold}>"Install DHORA"</Text> or <Text style={styles.bold}>"Add to Home screen"</Text> to download instantly.
                  </Text>
                </View>
              </>
            )}
          </View>

          <Button
            title="Got It"
            variant="accent"
            size="md"
            onPress={onClose}
            style={{ width: '100%' }}
          />
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.md,
  },
  card: {
    width: '100%',
    maxWidth: 400,
    borderRadius: RADIUS.xl,
    borderWidth: 1,
    padding: SPACING.lg,
    position: 'relative',
  },
  closeBtn: {
    position: 'absolute',
    top: SPACING.md,
    right: SPACING.md,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  brandHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingRight: 28,
    marginBottom: SPACING.md,
  },
  logo: {
    width: 48,
    height: 48,
    borderRadius: RADIUS.md,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 2,
  },
  stepsBox: {
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    padding: SPACING.md,
    gap: 12,
    marginBottom: SPACING.md,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  bold: {
    fontWeight: '700',
  },
});
