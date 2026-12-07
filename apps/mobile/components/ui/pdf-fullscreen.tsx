import { nativeTheme } from "@/styles/native-theme";
import { useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ScreenFrame } from "@/components/layout/screen-frame";
import { useAppTranslation } from "@/localization/use-app-translation";
import { Button } from "./button";
import { Image } from "./image";
import { PdfPageControls, PdfTool } from "./pdf-page-controls";
import { NavigationSurface, useNavigationMaterial } from "./navigation-surface";

type Props = Readonly<{
  name: string;
  page: number;
  count: number;
  imageUri?: string;
  text?: string;
  error: boolean;
  onPage: (page: number) => void;
  onRetry: () => void;
  onClose: () => void;
}>;

export function PdfFullscreen(props: Props) {
  const { t } = useAppTranslation();
  const material = useNavigationMaterial();
  return (
    <Modal
      testID="pdf-fullscreen"
      visible
      animationType="none"
      presentationStyle="fullScreen"
      supportedOrientations={[
        "portrait",
        "portrait-upside-down",
        "landscape-left",
        "landscape-right",
      ]}
      onRequestClose={props.onClose}
    >
      <SafeAreaProvider>
        <ScreenFrame standalone>
          <View style={styles.header}>
            <Text numberOfLines={2} style={styles.title}>
              {props.name}
            </Text>
            <PdfTool label={t("documents.closePreview")} symbol="×" onPress={props.onClose} />
          </View>
          <Reader key={props.page} {...props} material={material} />
        </ScreenFrame>
      </SafeAreaProvider>
    </Modal>
  );
}

function Reader({
  imageUri,
  text,
  name,
  page,
  count,
  error,
  onPage,
  onRetry,
  material,
}: Props & {
  material: ReturnType<typeof useNavigationMaterial>;
}) {
  const { t } = useAppTranslation();
  const [zoom, setZoom] = useState(1);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [ratio, setRatio] = useState(0.7);
  const width = Math.max(1, Math.min(viewport.width - 24, (viewport.height - 24) * ratio)) * zoom;
  const height = width / ratio;
  const horizontal = useReadingPosition("x", viewport.width, width);
  const vertical = useReadingPosition("y", viewport.height, height);
  const pageLabel = t("documents.page", { page: page + 1, count });
  const ready = Boolean(imageUri) && !error;
  return (
    <>
      <View
        testID="pdf-viewport"
        style={styles.viewport}
        onLayout={({ nativeEvent: { layout } }) =>
          setViewport({ width: layout.width, height: layout.height })
        }
      >
        {error ? (
          <View style={styles.message}>
            <Text accessibilityRole="alert" style={styles.error}>
              {t("documents.previewError")}
            </Text>
            <Button label={t("database.errorAction")} onPress={onRetry} />
          </View>
        ) : imageUri ? (
          <ScrollView
            testID="pdf-scroll-y"
            {...vertical}
            nestedScrollEnabled
            style={styles.viewport}
            contentContainerStyle={{ minHeight: viewport.height, justifyContent: "center" }}
          >
            <ScrollView
              testID="pdf-scroll-x"
              {...horizontal}
              horizontal
              nestedScrollEnabled
              style={{ height }}
              contentContainerStyle={{
                minWidth: viewport.width,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <Image
                accessible
                accessibilityLabel={`${name}, ${pageLabel}${text ? `. ${text}` : ""}`}
                source={{ uri: imageUri }}
                contentFit="contain"
                onLoad={({ source }) => {
                  if (source.width > 0 && source.height > 0) setRatio(source.width / source.height);
                }}
                style={{ width, height }}
              />
            </ScrollView>
          </ScrollView>
        ) : (
          <Text accessibilityLiveRegion="polite" style={styles.message}>
            {t("documents.loading")}
          </Text>
        )}
      </View>
      <NavigationSurface material={material} style={styles.toolbar}>
        <PdfPageControls
          label={count ? pageLabel : t("documents.loading")}
          previousDisabled={page === 0 || (!ready && !error)}
          nextDisabled={page + 1 >= count || (!ready && !error)}
          onPrevious={() => onPage(page - 1)}
          onNext={() => onPage(page + 1)}
        />
        <View style={styles.row}>
          <PdfTool
            label={t("documents.zoomOut")}
            symbol="−"
            disabled={!ready || zoom === 1}
            onPress={() => setZoom((value) => Math.max(1, value - 0.5))}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("documents.fitPage")}
            accessibilityState={{ disabled: !ready }}
            disabled={!ready}
            onPress={() => setZoom(1)}
            android_ripple={{ color: `${nativeTheme.accent.slice(0, 7)}24` }}
            style={styles.fit}
          >
            <Text style={styles.fitText}>
              {Math.round(zoom * 100)}% · {t("documents.fitPage")}
            </Text>
          </Pressable>
          <PdfTool
            label={t("documents.zoomIn")}
            symbol="+"
            disabled={!ready || zoom === 3}
            onPress={() => setZoom((value) => Math.min(3, value + 0.5))}
          />
        </View>
      </NavigationSurface>
    </>
  );
}

// Keep the point at the centre of the visible page when the viewport changes.
function useReadingPosition(axis: "x" | "y", viewport: number, pageSize: number) {
  const ref = useRef<ComponentRef<typeof ScrollView>>(null);
  const centre = useRef<number | null>(null);
  const dragging = useRef(false);
  const size = axis === "x" ? "width" : "height";
  const onScroll = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const visible = nativeEvent.layoutMeasurement[size];
    const content = nativeEvent.contentSize[size];
    if (dragging.current && content > visible) {
      centre.current = (nativeEvent.contentOffset[axis] + visible / 2) / content;
    }
  };
  useLayoutEffect(() => {
    dragging.current = false;
    if (centre.current === null || viewport <= 0) return;
    const offset = Math.max(
      0,
      Math.min(pageSize - viewport, centre.current * pageSize - viewport / 2),
    );
    ref.current?.scrollTo({ [axis]: offset, animated: false });
  }, [axis, pageSize, viewport]);
  return {
    ref,
    onScroll,
    scrollsToTop: axis === "y",
    onScrollToTop: () => {
      dragging.current = false;
      centre.current = 0;
    },
    scrollEventThrottle: 16,
    onScrollBeginDrag: () => {
      dragging.current = true;
    },
    onScrollEndDrag: () => {
      dragging.current = false;
    },
    onMomentumScrollBegin: () => {
      dragging.current = true;
    },
    onMomentumScrollEnd: () => {
      dragging.current = false;
    },
  };
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 20,
    paddingRight: 8,
    paddingVertical: 4,
  },
  title: { flex: 1, color: nativeTheme.primary, fontSize: 17, fontWeight: "600" },
  viewport: { flex: 1 },
  message: { padding: 24, gap: 16, color: nativeTheme.secondary },
  error: { color: nativeTheme.danger, fontSize: 16 },
  toolbar: { width: "100%", maxWidth: 520, alignSelf: "center", marginVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8 },
  fit: {
    flex: 1,
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 8,
  },
  fitText: { color: nativeTheme.accent, fontSize: 15, textAlign: "center" },
});
