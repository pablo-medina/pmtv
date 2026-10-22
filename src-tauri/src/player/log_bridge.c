#include <stdarg.h>
#include <stdio.h>

extern void pmtv_vlc_log_message(void *opaque, int level, const char *message);

/* Keep platform-specific va_list handling in C instead of guessing its Rust ABI. */
void pmtv_vlc_log_bridge(void *opaque, int level, const void *context,
                         const char *format, va_list arguments) {
    (void)context;
    if (level < 2 || !format) return;
    char message[2048];
    vsnprintf(message, sizeof(message), format, arguments);
    message[sizeof(message) - 1] = '\0';
    pmtv_vlc_log_message(opaque, level, message);
}
