# Android Material 3 implementation

## Direction

The canvas is **#010101** on both platforms. Android uses a dark Material palette
generated from the green #72B48E brand seed. Wallpaper colors do not replace the
brand palette. Tonal surfaces distinguish controls without turning the canvas
grey. Semantic warning and destructive colors retain their meaning.

The composition follows the frontend skill: vehicle identity anchors the workspace,
each screen has one primary action, and spacing, typography and dividers replace
unnecessary cards. iOS retains its system controls, sheets and glass presentation.

## Implementation areas

| Area                             | Delivered behavior                                                                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Theme and typography             | Seeded Material color roles, Android typography and shapes, shared near-black canvas, semantic runtime variables.                                                                                 |
| Controls and feedback            | Native Compose buttons, outlined fields, segments, icon buttons and menus; Material ripple for custom list rows.                                                                                  |
| Forms and selection              | Native date/time dialogs, Material confirmations, contextual validation, native save/cancel toolbar, UTC-safe time conversion.                                                                    |
| Navigation and adaptive layout   | Native phone tabs, a Material NavigationRailView exposed through a local Android-only Expo module, adaptive list/detail workspace and large-text navigation.                                      |
| Sheets, back and motion          | Short choices in a Material modal bottom sheet, editors in the Android stack, dirty-form removal guards, predictive-back configuration and native transition/interaction feedback.                |
| Screen hierarchy and documents   | Contextual extended FABs on populated history/fuel lists, compact empty-state actions, supporting Documents action, plain detail/form layout and native PDF actions with corrected system insets. |
| Platform polish and verification | Monochrome adaptive icon, regression tests, release builds, native phone/tablet checks and retained Apple presentation.                                                                           |

## Implementation rules

- Settings render one native Material list item per row in plain sections. Do not wrap rows in a
  universal `FieldGroup` section: it adds another `ListItem` with duplicate background and padding.
- Use `useRouter()` in components, never the module-level Expo router. After a configuration change
  such as a new system text size, the module-level router can be unbound and crash navigation.
- The manifest enables predictive back, but that alone is not acceptance evidence. See the
  [open acceptance checks](current-status.md#open-acceptance-and-release-gates).
