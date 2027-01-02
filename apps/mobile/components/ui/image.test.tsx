import { render, screen } from "@testing-library/react-native";

import { Image } from "./image";

it("never lets decrypted images reach the disk cache", async () => {
  await render(<Image source={{ uri: "file:///vault-view/photo.jpg" }} testID="photo" />);
  expect(screen.getByTestId("photo").props.cachePolicy).toBe("memory");
});
