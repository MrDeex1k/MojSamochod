import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useAppTranslation } from "@/localization/use-app-translation";
import { nativeTheme } from "@/styles/native-theme";
import { IconAction } from "./icon-action";

const icons = {
  "×": "close",
  "‹": "previous",
  "›": "next",
  "−": "zoom-out",
  "+": "zoom-in",
} as const;

export type PdfToolSymbol = keyof typeof icons;

/** A 48pt icon control whose full localized label is exposed only to assistive technology. */
export function PdfTool({
  label,
  symbol,
  disabled = false,
  onPress,
}: Readonly<{ label: string; symbol: PdfToolSymbol; disabled?: boolean; onPress: () => void }>) {
  if (Platform.OS === "android") {
    return <IconAction icon={icons[symbol]} label={label} disabled={disabled} onPress={onPress} />;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={styles.tool}
    >
      <Text
        accessible={false}
        allowFontScaling={false}
        style={[styles.symbol, disabled && styles.disabled]}
      >
        {symbol}
      </Text>
    </Pressable>
  );
}

/**
 * Keeps previous/next paging on one row at every width and text size: the controls stay fixed
 * 48pt icon targets and only the centered page counter wraps.
 */
export function PdfPageControls({
  label,
  previousDisabled,
  nextDisabled,
  onPrevious,
  onNext,
}: Readonly<{
  label?: string;
  previousDisabled: boolean;
  nextDisabled: boolean;
  onPrevious: () => void;
  onNext: () => void;
}>) {
  const { t } = useAppTranslation();
  return (
    <View style={styles.row}>
      <PdfTool
        label={t("documents.previousPage")}
        symbol="‹"
        disabled={previousDisabled}
        onPress={onPrevious}
      />
      <Text accessibilityLiveRegion="polite" style={styles.counter}>
        {label}
      </Text>
      <PdfTool
        label={t("documents.nextPage")}
        symbol="›"
        disabled={nextDisabled}
        onPress={onNext}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8 },
  tool: { width: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
  symbol: { color: nativeTheme.accent, fontSize: 30, textAlign: "center" },
  disabled: { color: nativeTheme.secondary },
  counter: {
    flex: 1,
    color: nativeTheme.primary,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    textAlign: "center",
    paddingVertical: 8,
  },
});
