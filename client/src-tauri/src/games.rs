//! Recognises well-known games from the names of the programs running on the PC.
//! Only a program name is compared; nothing else about the PC leaves it, and the whole feature can be
//! switched off in Settings ("Show the game I'm playing").

/// (program file name in lower case, name shown to friends)
const GAMES: &[(&str, &str)] = &[
    ("valorant-win64-shipping.exe", "VALORANT"),
    ("league of legends.exe", "League of Legends"),
    ("cs2.exe", "Counter-Strike 2"),
    ("csgo.exe", "Counter-Strike"),
    ("dota2.exe", "Dota 2"),
    ("fortniteclient-win64-shipping.exe", "Fortnite"),
    ("robloxplayerbeta.exe", "Roblox"),
    ("gta5.exe", "Grand Theft Auto V"),
    ("rdr2.exe", "Red Dead Redemption 2"),
    ("eldenring.exe", "ELDEN RING"),
    ("sekiro.exe", "Sekiro"),
    ("darksoulsiii.exe", "DARK SOULS III"),
    ("overwatch.exe", "Overwatch 2"),
    ("rocketleague.exe", "Rocket League"),
    ("r5apex.exe", "Apex Legends"),
    ("destiny2.exe", "Destiny 2"),
    ("rainbowsix.exe", "Rainbow Six Siege"),
    ("tslgame.exe", "PUBG"),
    ("witcher3.exe", "The Witcher 3"),
    ("cyberpunk2077.exe", "Cyberpunk 2077"),
    ("hogwartslegacy.exe", "Hogwarts Legacy"),
    ("minecraft.windows.exe", "Minecraft"),
    ("minecraftlauncher.exe", "Minecraft"),
    ("terraria.exe", "Terraria"),
    ("stardew valley.exe", "Stardew Valley"),
    ("amongus.exe", "Among Us"),
    ("fallguys_client_game.exe", "Fall Guys"),
    ("genshinimpact.exe", "Genshin Impact"),
    ("wow.exe", "World of Warcraft"),
    ("wowclassic.exe", "World of Warcraft Classic"),
    ("hearthstone.exe", "Hearthstone"),
    ("factorio.exe", "Factorio"),
    ("rustclient.exe", "Rust"),
    ("left4dead2.exe", "Left 4 Dead 2"),
    ("brawlhalla.exe", "Brawlhalla"),
    ("paladins.exe", "Paladins"),
    ("dolphin.exe", "Dolphin (Wii / GameCube)"),
    ("retroarch.exe", "RetroArch"),
    ("yuzu.exe", "Nintendo Switch emulator"),
    ("ryujinx.exe", "Nintendo Switch emulator"),
];

/// The first known game among the running programs, if any.
pub fn match_game<'a>(running: impl IntoIterator<Item = &'a str>) -> Option<&'static str> {
    for name in running {
        let lower = name.to_ascii_lowercase();
        if let Some((_, game)) = GAMES.iter().find(|(exe, _)| *exe == lower) {
            return Some(game);
        }
    }
    None
}

/// Scans the running programs (Windows, Linux, macOS).
pub fn detect() -> Option<&'static str> {
    use sysinfo::{ProcessesToUpdate, System};
    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All, true);
    let names: Vec<String> = sys
        .processes()
        .values()
        .map(|p| p.name().to_string_lossy().into_owned())
        .collect();
    match_game(names.iter().map(String::as_str))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_ignoring_case() {
        assert_eq!(
            match_game(["explorer.exe", "CS2.EXE"]),
            Some("Counter-Strike 2")
        );
        assert_eq!(
            match_game(["Dolphin.exe"]),
            Some("Dolphin (Wii / GameCube)")
        );
    }

    #[test]
    fn ignores_everything_else() {
        assert_eq!(match_game(["chrome.exe", "code.exe", "svchost.exe"]), None);
        assert_eq!(match_game(Vec::<&str>::new()), None);
        assert_eq!(match_game(["cs2"]), None);
    }

    #[test]
    fn list_is_clean() {
        let mut seen = std::collections::HashSet::new();
        for (exe, game) in GAMES {
            assert_eq!(*exe, exe.to_ascii_lowercase(), "{exe} must be lower case");
            assert!(!game.is_empty());
            assert!(seen.insert(*exe), "duplicate {exe}");
        }
    }

    #[test]
    fn scanning_the_real_process_list_does_not_panic() {
        let _ = detect();
    }
}
