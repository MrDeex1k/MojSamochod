import { Image as ExpoImage } from "expo-image";
import { styled } from "nativewind";
import type { ComponentProps } from "react";

const StyledImage = styled(ExpoImage, { className: "style" });

/**
 * Images may be decrypted vault views, so they must never reach expo-image's disk cache, which is
 * its default. The policy is fixed here instead of being left to each screen.
 */
export function Image(props: Omit<ComponentProps<typeof StyledImage>, "cachePolicy">) {
  return <StyledImage {...props} cachePolicy="memory" />;
}
