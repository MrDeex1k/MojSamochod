import { test } from "@e2e-dev/mobile";
import { expect, type Locator } from "e2e";

test("keeps the first vehicle after a cold restart", async ({ app, device, platform, screen }) => {
  await app.clearState();

  // The iOS keyboard can appear after fill resolves. Dismissing it too early leaves it over the
  // next field, so wait for it first. It never appears when a hardware keyboard is connected.
  // Tap the blank form gutter: numeric keyboards may have no dismiss key, and
  // device.dismissKeyboard() finds no point clear of controls on this form.
  const dismissKeyboard = async () => {
    if (platform !== "ios") return;
    await expect
      .poll(() => device.isKeyboardShown(), { timeout: 3_000 })
      .toBe(true)
      .catch(() => undefined);
    if (!(await device.isKeyboardShown())) return;
    await screen.tapAt({ x: 8, y: 200 });
    await expect.poll(() => device.isKeyboardShown()).toBe(false);
  };

  // scrollUntilVisible accepts a sliver at the screen edge, which is too thin to tap reliably.
  const reveal = async (target: Locator) => {
    await screen.scrollUntilVisible(target);
    const box = await target.boundingBox();
    if (box && box.height < 24) await screen.swipe({ direction: "down" });
  };

  await screen.getByTestId("first-vehicle-make").fill("Volvo");
  await screen.getByTestId("first-vehicle-model").fill("V60");
  await dismissKeyboard();

  const capacity = screen.getByTestId("vehicle-fuel-tank-capacity");
  await reveal(capacity);
  await capacity.fill("50");
  await dismissKeyboard();

  const save = screen.getByTestId("first-vehicle-save");
  await reveal(save);
  await save.tap();

  const vehicle = screen.getByText("Volvo V60");
  await expect(vehicle).toBeVisible();

  await app.restart();
  await expect(vehicle).toBeVisible();
});
