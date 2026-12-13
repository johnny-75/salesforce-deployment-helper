# Compact user actions

## Recommended approach
Replace the stack of buttons in each Users row with one **three-dot menu** at the far right. Keep the role selector visible, since it is a frequent edit. This makes the rows shorter and gives the user details more room.

## Menu contents
Show only the actions already allowed for that user:
- **Active:** Reset password, Sign out everywhere, Reset MFA; a divider, then Deactivate in the destructive color.
- **Invited:** Send again; a divider, then Cancel invitation in the destructive color.
- **Disabled:** Reactivate.

Use an icon and a readable label for every menu item. The trigger has an accessible name such as “Actions for jane@example.com” and a tooltip saying “User actions”. Keep it visible rather than requiring a hover.

## Behaviour and appearance
- Keep every existing confirmation dialog, permission check, disabled state, success message and error message unchanged.
- Close the menu when an action is selected; show the existing confirmation dialog where required.
- Use a narrow, right-aligned Actions column and a consistent square trigger instead of the current wide, wrapping button group.
- On small screens, keep the menu within the visible screen and use comfortable touch targets. Retain the existing table scrolling; do not redesign the rest of the Users page.

## Technical details
Use the existing Button and DropdownMenu components and semantic theme colors. Change only the Users presentation; no API, authorization or lifecycle-rule changes.

## Verification
Check menus for active, invited and disabled users; open and cancel confirmation dialogs; verify keyboard operation, read-only access and desktop/mobile fit. Run the existing users tests. Use the signed-in staging admin to inspect the real Users page without changing accounts or issuing links.
