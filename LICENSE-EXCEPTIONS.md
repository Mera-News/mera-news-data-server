# Additional permissions

Mera Labs B.V., the copyright holder, grants these additional permissions under section 7 of the GNU Affero General Public License version 3 ("AGPL"). They apply to the code in this repository that Mera Labs B.V. holds the copyright in or may license on these terms.

## 1. Closed platform components

You may link or combine the software with the components below, in any version, together with the libraries and models they bring with them, and convey the result. Their source code does not have to be part of the Corresponding Source, and their own licences keep applying to them.

- System libraries, SDKs and services that Apple or Google provides for their platforms, including Google Play services, Google Play Billing, Play Integrity, Play Install Referrer, Google Sign-In, Firebase and ML Kit.
- The Intercom and RevenueCat SDKs.
- Runtime libraries that a chip maker provides for its processors, such as those in Qualcomm's Hexagon SDK.
- The Microsoft libraries shipped with ONNX Runtime, including DirectML and the DirectX shader compiler.

All other parts of the combined work stay under the AGPL.

## 2. Plugins for the Mera News Pod

A "Plugin" is a separate module that the Mera News Pod loads and that uses the pod only through the Plugin Interface. The "Plugin Interface" is what `docs/plugins.md` and `src/plugin-api.ts` in the mera-news-pod repository describe.

You may load, link or combine a Plugin with the software, and convey the Plugin alone or together with the software, under terms of your choice for the Plugin. The Plugin's source code does not have to be part of the Corresponding Source. Using the names and type declarations of the Plugin Interface in a Plugin does not put the Plugin under the AGPL.

The software itself, with any changes to it, stays under the AGPL. A module that contains other code from this repository is not a Plugin for this permission, except code that this repository offers under another licence.

## Keeping or removing these permissions

When you convey a copy of the software, changed or not, you may remove any of these permissions from your copy, as section 7 of the AGPL allows. If you change the software, you may give the same permissions for your own changes, but you do not have to. If you do not, say so in this file.
