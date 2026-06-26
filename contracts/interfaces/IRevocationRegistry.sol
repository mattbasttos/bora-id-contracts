// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

/**
 * @title IRevocationRegistry
 * @notice Interface do registro de revogação StatusList2021 (RF03, RF06-RF08, RNF05/06/09).
 */
interface IRevocationRegistry {
    enum CredentialStatus {
        VALID,
        REVOKED,
        SUSPENDED
    }

    function listExists(bytes32 listId) external view returns (bool);

    function reserveIndex(bytes32 listId) external returns (uint256 index);

    function getStatus(bytes32 listId, uint256 index) external view returns (CredentialStatus);
}
