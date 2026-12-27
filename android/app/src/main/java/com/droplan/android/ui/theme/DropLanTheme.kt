package com.droplan.android.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

object DropLanColors {
    val Background = Color(0xFF0B0B12)
    val Surface = Color(0xFF141422)
    val SurfaceElevated = Color(0xFF1C1C2E)
    val SurfaceSentTint = Color(0xFF1A1730)
    val Border = Color(0xFF282842)
    val Purple = Color(0xFF7C6AF7)
    val PurpleDim = Color(0xFF5D4EE0)
    val Green = Color(0xFF22C55E)
    val GreenContainer = Color(0xFF0F291A)
    val Amber = Color(0xFFF59E0B)
    val AmberContainer = Color(0xFF2B200B)
    val Red = Color(0xFFEF4444)
    val RedContainer = Color(0xFF2D1216)
    val TextPrimary = Color(0xFFF4F4FA)
    val TextSecondary = Color(0xFFA0A3B8)
    val TextMuted = Color(0xFF71748A)
}

private val DropLanDarkScheme = darkColorScheme(
    primary = DropLanColors.Purple,
    onPrimary = Color.White,
    primaryContainer = DropLanColors.SurfaceSentTint,
    onPrimaryContainer = DropLanColors.TextPrimary,
    secondary = DropLanColors.Green,
    onSecondary = Color.Black,
    background = DropLanColors.Background,
    onBackground = DropLanColors.TextPrimary,
    surface = DropLanColors.Surface,
    onSurface = DropLanColors.TextPrimary,
    surfaceVariant = DropLanColors.SurfaceElevated,
    onSurfaceVariant = DropLanColors.TextSecondary,
    outline = DropLanColors.Border,
    error = DropLanColors.Red,
    onError = Color.White
)

private val DropLanTypography = Typography(
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 20.sp,
        lineHeight = 26.sp
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp
    ),
    bodyLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 15.sp,
        lineHeight = 21.sp
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 19.sp
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 15.sp
    )
)

@Composable
fun DropLanTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DropLanDarkScheme,
        typography = DropLanTypography,
        content = content
    )
}
