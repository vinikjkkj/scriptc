/* ML-KEM-512/768/1024 (FIPS 203), the arithmetic behind node:crypto's
 * ml-kem KeyObjects and encapsulate/decapsulate. The implementation is the
 * vendored mlkem-native (see vendor/README.md), portable C only: one
 * translation unit holding all three parameter sets, with the level
 * independent code emitted once. Randomness is drawn by the caller, so only
 * the deterministic entry points are built. Linked with scr_asym.c in programs
 * that can hold an ML-KEM key; the others get scr_mlkem_none.c. */
#define MLK_CONFIG_NAMESPACE_PREFIX scr_mlk
#define MLK_CONFIG_NO_RANDOMIZED_API
/* Resolved from the vendored src/common.h, so no include path is needed. */
#define MLK_CONFIG_FILE "../mlkem_native_config.h"

#define MLK_CONFIG_MULTILEVEL_WITH_SHARED
#define MLK_CONFIG_MONOBUILD_KEEP_SHARED_HEADERS
#define MLK_CONFIG_PARAMETER_SET 512
#include "../vendor/mlkem/mlkem_native.c"
#undef MLK_CONFIG_PARAMETER_SET
#undef MLK_CONFIG_MULTILEVEL_WITH_SHARED

#define MLK_CONFIG_MULTILEVEL_NO_SHARED
#define MLK_CONFIG_PARAMETER_SET 768
#include "../vendor/mlkem/mlkem_native.c"
#undef MLK_CONFIG_PARAMETER_SET
#undef MLK_CONFIG_MONOBUILD_KEEP_SHARED_HEADERS

#define MLK_CONFIG_PARAMETER_SET 1024
#include "../vendor/mlkem/mlkem_native.c"
#undef MLK_CONFIG_PARAMETER_SET
